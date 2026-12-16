import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveModels } from '../src/configStore.js';
import { saveVoiceBatch, loadLabRun, saveLabRun } from '../src/lab/labStore.js';
import { startLabRun } from '../src/lab/labRunner.js';
import { analyzeRun } from '../src/lab/compareAnalysis.js';

async function fixture(t, gateReply = null) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'gate-run-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  const capturedSpeech = new Set();
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks));
    const speech = req.headers['wx-scene-code'] === 'SPEECH_TO_TEXT';
    requests.push({ body, speech });
    if (body.traceId && speech) capturedSpeech.add(body.traceId);
    const gate = speech ? { stage: 'SPEECH_CAPTURE', available: true } : {
      stage: 'REPORT_CHECK', available: capturedSpeech.has(body.traceId), verdict: 'PASS',
      passed: true, score: 100, coverage: { total: 1, covered: 1, missing: [], fabricated: [] },
      issues: [], checks: [], judge: { enabled: false }
    };
    if (body.traceId && !speech && gateReply) return gateReply(res);
    res.end(JSON.stringify({ success: true, data: {
      text: speech ? '{"processed_text":"内膜厚8mm。"}' : '{"findings":"内膜正常。","conclusion":""}',
      ...(body.traceId ? { gate } : {})
    } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  await saveModels(dataDir, [{ id: 'm1', name: '测试院内模型', adapter: 'copilot',
    baseUrl: url, hospitalSOID: 'test-hospital', authType: 'none' }]);
  const batch = await saveVoiceBatch(dataDir, { cases: [2, 3].map(sourceRow => ({
    sourceRow, status: '成功', voiceText: '内膜厚8mm。', finalReport: '内膜厚8mm。'
  })) });
  return { requests, dataDir, options: { dataDir, voiceBatchId: batch.id,
    scenario1: { modelId: 'm1', promptTemplate: '{voiceInfo}' },
    scenario2: { modelId: 'm1', promptTemplate: '{voiceInfo} {templateInfo}' },
    gateSettings: { enabled: true, baseUrl: url.replace('127.0.0.1', 'localhost'), systemSourceNo: 'UIS' },
    templateText: '测试模板', concurrency: 2 } };
}

test('门禁模式仅调用门禁两步，隔离并发 trace，保留报告结果', async t => {
  const { options, requests, dataDir } = await fixture(t);
  const run = await startLabRun(options);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(r => r.body.traceId));
  const proxy = requests.filter(r => r.body.traceId);
  assert.equal(new Set(proxy.map(r => r.body.traceId)).size, 2);
  for (const trace of new Set(proxy.map(r => r.body.traceId))) {
    assert.deepEqual(proxy.filter(r => r.body.traceId === trace).map(r => r.speech), [true, false]);
  }
  assert.equal(run.results[0].scenario2Status, '成功');
  assert.equal(run.results[0].gateEvaluation.status, '可用');
  assert.equal(run.results[0].gateEvaluation.comparison, '未进行本地规则评测');
  assert.equal(run.gateSummary.available, 2);
  assert.equal(run.gateSummary.suspectedMisses, 0);
  assert.equal(run.gateSummary.agreementRate, null);
  const loaded = await loadLabRun(dataDir, run.id);
  assert.equal(loaded.results[0].gateEvaluation.gate.verdict, 'PASS');
  assert.equal(loaded.templateText, '测试模板');
  assert.equal(loaded.gateSettings.enabled, true);
});

test('门禁 HTTP 失败不回退直连，失败不进入门禁对照分母', async t => {
  const { options, requests } = await fixture(t, res => { res.writeHead(503); res.end('暂不可用'); });
  const run = await startLabRun(options);
  assert.equal(run.results[0].scenario2Status, '失败');
  assert.equal(run.results[0].gateEvaluation.status, '报告调用失败');
  assert.ok(requests.every(r => r.body.traceId));
  assert.equal(run.gateSummary.available, 0);
  assert.equal(run.gateSummary.callFailed, 2);
  assert.equal(run.gateSummary.agreementRate, null);
});

test('旧模式只调用院内模型，不额外请求门禁', async t => {
  const { options, requests } = await fixture(t);
  const run = await startLabRun({ ...options, gateSettings: undefined });
  assert.equal(requests.length, 4);
  assert.equal(requests.some(r => r.body.traceId), false);
  assert.equal(run.results[0].gateEvaluation, undefined);
});

test('续跑保留门禁模式和模板快照，不重复已完成样例', async t => {
  const { options, requests, dataDir } = await fixture(t);
  const first = await startLabRun(options);
  await saveLabRun(dataDir, { ...first, status: 'interrupted', results: first.results.slice(0, 1) });
  const resumed = await startLabRun({ ...options, runId: first.id, gateSettings: undefined, templateText: '更改的模板' });
  assert.equal(requests.length, 6);
  assert.equal(resumed.templateText, '测试模板');
  assert.equal(resumed.gateSummary.available, 2);
});

test('新门禁流水线的前后报告保存到历史记录，评测配对来自同次调用', async t => {
  const before = '{"findingsText":"内膜正常","conclusionText":""}';
  const after = '{"findingsText":"内膜厚8mm","conclusionText":""}';
  const { options, dataDir } = await fixture(t, res => res.end(JSON.stringify({ success: true,
    data: { text: after }, gate: { stage: 'REPORT_CHECK', verdict: 'FAIL', rewriteApplied: true },
    pipeline: [{ stage: 'REPORT_CHECK', response: { success: true, data: { text: before } } }]
  })));
  const run = await startLabRun(options);
  const loaded = await loadLabRun(dataDir, run.id);
  assert.equal(loaded.results[0].gateEvaluation.beforeReportText, before);
  assert.equal(loaded.results[0].gateEvaluation.reportText, after);
  assert.equal(loaded.results[0].gateEvaluation.pairAvailable, true);
  await saveModels(dataDir, [{ id: 'judge', name: '独立评委', baseUrl: 'https://api.deepseek.com', model: 'test' }]);
  let gateCalls = 0;
  await analyzeRun({ dataDir, run: loaded, modelId: 'judge', modelCaller: async (_, prompt) => {
    if (prompt.includes('你是独立报告质量评委')) {
      gateCalls++;
      return { ok: true, outputText: JSON.stringify({ verdict: '有改进', reason: '修复厚度遗漏',
        changes: [{ before: '内膜正常', after: '内膜厚8mm', effect: '改进', assessment: '口述明确8mm' }], remainingIssues: [], newIssues: [] }) };
    }
    return { ok: true, outputText: JSON.stringify({ cases: [2, 3].map(rowNumber => ({ rowNumber, issues: [] })) }) };
  } });
  assert.equal(gateCalls, 2);
  const evaluated = await loadLabRun(dataDir, run.id);
  assert.equal(evaluated.results[0].gateEvaluation.improvement.verdict, '有改进');
  assert.equal(evaluated.results[0].gateEvaluation.improvement.modelId, 'judge');
});

test('v0.3.11不依赖pipeline，标准化报告对与服务改动标记完整落盘', async t => {
  const compare = { changed: true, draft: { findings: '内膜正常', conclusion: '' }, final: { findings: '内膜厚8mm', conclusion: '' } };
  const { options, dataDir } = await fixture(t, res => res.end(JSON.stringify({ success: true,
    data: { text: JSON.stringify({ findingsText: '内膜厚8mm', conclusionText: '' }) },
    gate: { verdict: 'FAIL', rewriteApplied: true }, reportCompare: compare
  })));
  const run = await startLabRun(options);
  const loaded = await loadLabRun(dataDir, run.id);
  const e = loaded.results[0].gateEvaluation;
  assert.deepEqual(e.reportCompare, compare);
  assert.equal(e.comparisonSource, 'reportCompare');
  assert.equal(e.pairAvailable, true);
  assert.equal(e.status, '可用');
});
