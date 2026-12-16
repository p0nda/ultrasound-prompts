import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveModels } from '../src/configStore.js';
import { saveVoiceBatch, loadLabRun, saveLabRun, saveLabProgress, loadLabProgress, markInterruptedAnalyses } from '../src/lab/labStore.js';
import { startLabRun } from '../src/lab/labRunner.js';
import { analyzeRun } from '../src/lab/compareAnalysis.js';

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'model-evaluation-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await saveModels(dataDir, [
    { id: 'inside', name: '院内测试', baseUrl: 'http://localhost:9', model: 'test' },
    { id: 'judge', name: '评测测试', baseUrl: 'https://api.deepseek.com', model: 'test' }
  ]);
  const batch = await saveVoiceBatch(dataDir, { cases: [2, 3].map(sourceRow => ({
    sourceRow, voiceText: '内膜厚8mm', finalReport: '内膜厚8mm', status: '成功'
  })) });
  return { dataDir, voiceBatchId: batch.id,
    scenario1: { modelId: 'inside', promptTemplate: '旧修正 {voiceInfo}' },
    scenario2: { modelId: 'inside', promptTemplate: '旧报告 {voiceInfo}' },
    promptScheme: { id: 'scheme-a', name: '方案A', version: 1 },
    modelCaller: async () => ({ ok: true, outputText: '{"findings":"没有内膜数值","conclusion":""}' })
  };
}

test('院内结果落盘但尚未评测时，不产生规则问题和占比，并保留方案快照', async t => {
  const options = await fixture(t);
  const run = await startLabRun(options);
  const saved = await loadLabRun(options.dataDir, run.id);
  assert.equal(saved.promptScheme.name, '方案A');
  assert.equal(saved.summary, null);
  assert.equal(saved.results[0].issuesSource, 'pending');
  assert.deepEqual(saved.results[0].issues, []);
});

test('整批评测结束前不发布占比；结束后按模型结果计算', async t => {
  const options = await fixture(t);
  const run = await startLabRun(options);
  const snapshots = [];
  const result = await analyzeRun({ dataDir: options.dataDir, run, modelId: 'judge', batchSize: 1,
    onProgress: () => snapshots.push(structuredClone(run)),
    modelCaller: async (model, prompt) => {
      const rowNumber = prompt.includes('行号 2') ? 2 : 3;
      return { ok: true, outputText: JSON.stringify({ cases: [{ rowNumber, issues: rowNumber === 2
        ? [{ scope: '场景二', type: '信息丢失', severity: '中', description: '漏写数值' }] : [] }] }) };
    }
  });
  assert.ok(snapshots.filter(s => s.analysis.status === 'running').every(s => s.summary === null));
  assert.equal(result.summary.issueRate, '50%');
  assert.equal(result.summary.source, 'model');
});

test('漏行、超时与重新评测失败不能保留旧规则或旧模型结果冒充通过', async t => {
  const options = await fixture(t);
  const run = await startLabRun(options);
  run.summary = { issueRate: '100%' };
  run.results.forEach(item => { item.issuesSource = 'rule'; item.issues = [{ description: '旧规则' }]; });
  await analyzeRun({ dataDir: options.dataDir, run, modelId: 'judge',
    modelCaller: async () => ({ ok: true, outputText: '{"cases":[{"rowNumber":2,"issues":[]}]}' }) });
  assert.equal(run.analysis.status, 'partial');
  assert.equal(run.analysis.analyzedCases, 1);
  assert.equal(run.summary, null);
  assert.equal(run.results[1].issuesSource, 'failed');
  assert.deepEqual(run.results[1].issues, []);
  await analyzeRun({ dataDir: options.dataDir, run, modelId: 'judge',
    modelCaller: async () => { throw new Error('评测超时'); } });
  assert.equal(run.analysis.status, 'failed');
  assert.equal(run.summary, null);
  assert.equal(run.results[0].issuesSource, 'failed');
});

test('缺少 issues 字段的模型回复不视为有效的无问题判定', async t => {
  const options = await fixture(t);
  const run = await startLabRun(options);
  await analyzeRun({ dataDir: options.dataDir, run, modelId: 'judge',
    modelCaller: async () => ({ ok: true, outputText: '{"cases":[{"rowNumber":2},{"rowNumber":3,"issues":"无"}]}' }) });
  assert.equal(run.analysis.analyzedCases, 0);
  assert.equal(run.analysis.status, 'failed');
  assert.equal(run.summary, null);
});

test('自动流程先完成全部院内调用再评测，评测使用方案快照且失败可单独重试', async t => {
  const { startLabWorkflow } = await import('../src/lab/labWorkflow.js');
  const options = await fixture(t);
  const phases = [];
  const run = await startLabWorkflow({ ...options, analysisModelId: 'judge',
    modelCaller: async (model, prompt, extra) => {
      phases.push(model.id);
      if (model.id === 'inside') return { ok: true, outputText: extra.sceneCode === 'SPEECH_TO_TEXT'
        ? '{"processed_text":"修正结果"}' : '{"findings":"院内报告","conclusion":""}' };
      assert.match(prompt, /旧修正/);
      assert.match(prompt, /旧报告/);
      assert.match(prompt, /院内报告/);
      return { ok: false, error: '评测超时' };
    }
  });
  assert.deepEqual(phases.slice(0, 4), ['inside', 'inside', 'inside', 'inside']);
  assert.ok(phases.slice(4).every(id => id === 'judge'));
  assert.equal(run.status, 'completed');
  assert.equal(run.analysis.status, 'failed');
  assert.equal(run.summary, null);
  assert.equal(run.evaluationModel.id, 'judge');
  assert.equal(run.promptScheme.name, '方案A');
  await analyzeRun({ dataDir: options.dataDir, run, modelId: 'judge',
    modelCaller: async () => ({ ok: true, outputText: '{"cases":[{"rowNumber":2,"issues":[]},{"rowNumber":3,"issues":[]}]}' }) });
  assert.equal(run.summary.issueRate, '0%');
});

test('评测模型不可用时启动即拒绝，避免先消耗院内调用', async t => {
  const { startLabWorkflow } = await import('../src/lab/labWorkflow.js');
  const options = await fixture(t);
  let calls = 0;
  await assert.rejects(startLabWorkflow({ ...options, analysisModelId: 'missing',
    modelCaller: async () => { calls++; } }), /不存在/);
  assert.equal(calls, 0);
});

test('服务重启时评测标记中断，进度与完整记录一致且不保留占比', async t => {
  const options = await fixture(t);
  const run = await startLabRun(options);
  run.analysis = { status: 'running', analyzedCases: 1 };
  run.summary = { source: 'model', issueRate: '0%' };
  await saveLabRun(options.dataDir, run); await saveLabProgress(options.dataDir, run);
  await markInterruptedAnalyses(options.dataDir);
  const snap = await loadLabProgress(options.dataDir, run.id);
  const full = await loadLabRun(options.dataDir, run.id);
  assert.equal(snap.analysis.status, 'interrupted');
  assert.equal(full.analysis.status, 'interrupted');
  assert.equal(snap.summary, null);
  assert.equal(full.results.length, 2);
});

test('中断续跑仍使用原提示词与模板，旧记录补上评测模型信息', async t => {
  const { startLabWorkflow } = await import('../src/lab/labWorkflow.js');
  const options = await fixture(t);
  const first = await startLabRun({ ...options, templateText: '旧模板' });
  await saveLabRun(options.dataDir, { ...first, status: 'interrupted', results: first.results.slice(0, 1) });
  const calls = [];
  const resumed = await startLabWorkflow({ ...options, runId: first.id, analysisModelId: 'judge',
    scenario1: { modelId: 'inside', promptTemplate: '新提示词 {voiceInfo}' }, templateText: '新模板',
    modelCaller: async (model, prompt) => {
      calls.push(model.id);
      assert.doesNotMatch(prompt, /新提示词|新模板/);
      if (model.id === 'inside') return { ok: true, outputText: '{"processed_text":"继续","findings":"报告"}' };
      return { ok: true, outputText: '{"cases":[{"rowNumber":2,"issues":[]},{"rowNumber":3,"issues":[]}]}' };
    }
  });
  assert.deepEqual(calls, ['inside', 'inside', 'judge', 'judge']);
  assert.equal(resumed.evaluationModel.id, 'judge');
  assert.equal(resumed.templateText, '旧模板');
  assert.equal(resumed.summary.issueRate, '0%');
});
