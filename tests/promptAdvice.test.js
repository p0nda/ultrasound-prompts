import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildAdvicePrompt, generatePromptAdvice, summarizeIssues } from '../src/lab/promptAdvice.js';
import { saveModels } from '../src/configStore.js';

const RUN = {
  id: 'run-test',
  status: 'completed', caseCount: 2,
  analysis: { status: 'completed', analyzedCases: 2 },
  summary: { source: 'model', total: 2 },
  promptScheme: { id: 'scheme-a', name: '方案A', version: 1 },
  scenario1: { promptTemplate: '场景一提示词 {voiceInfo}', modelId: 'm1' },
  scenario2: { promptTemplate: '场景二提示词 {voiceInfo}', modelId: 'm2' },
  results: [
    {
      rowNumber: 2,
      issuesSource: 'model',
      originalVoice: '子宫，六七七七六八',
      scenario1ProcessedText: '左右径76mm',
      finalReport: '左右径77mm',
      scenario2Findings: '左右径76mm',
      issues: [
        { scope: '场景一', type: '信息编造', description: '把77改成76', evidence: '口述七七 → 输出76' },
        { scope: '场景二', type: '字段不一致', description: '左右径不一致', evidence: '77 vs 76' }
      ]
    },
    {
      rowNumber: 3,
      issuesSource: 'model',
      issues: [{ scope: '场景一', type: '信息丢失', description: '丢了宫颈长度', evidence: '' }]
    }
  ]
};

test('summarizeIssues 按场景与类型统计，并收集典型样例', () => {
  const s = summarizeIssues(RUN);
  assert.equal(s.totals['场景一'], 2);
  assert.equal(s.totals['场景二'], 1);
  assert.equal(s.byScope['场景一'].get('信息编造'), 1);
  assert.equal(s.byScope['场景一'].get('信息丢失'), 1);
  assert.equal(s.byScope['场景二'].get('字段不一致'), 1);
  assert.equal(s.examples['场景一'].length, 2);
  assert.equal(s.examples['场景二'].length, 1);
});

test('buildAdvicePrompt 带上提示词原文、问题统计与示例证据', () => {
  const prompt = buildAdvicePrompt(RUN, summarizeIssues(RUN));
  assert.match(prompt, /场景一提示词 \{voiceInfo\}/);
  assert.match(prompt, /场景二提示词 \{voiceInfo\}/);
  assert.match(prompt, /信息编造/);
  assert.match(prompt, /把77改成76/);
  assert.match(prompt, /六七七七六八/);
  assert.match(prompt, /只输出建议本身/);
});

test('没有检出问题时直接报错，且不调用模型', async () => {
  let called = false;
  await assert.rejects(
    generatePromptAdvice({
      dataDir: os.tmpdir(),
      run: { results: [{ rowNumber: 1, issues: [] }] },
      modelCaller: async () => { called = true; return { ok: true, outputText: 'x' }; }
    }),
    /没有检出问题/
  );
  assert.equal(called, false);
});

test('generatePromptAdvice 默认使用院外 DeepSeek 生成建议', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'advice-'));
  await saveModels(dataDir, [{
    id: 'm2',
    name: '测试模型',
    baseUrl: 'https://api.deepseek.com',
    model: 'test',
    apiKey: 'k',
    authType: 'none',
    timeoutMs: 1000,
    maxTokens: 100,
    enabled: true
  }]);
  let captured = null;
  const res = await generatePromptAdvice({
    dataDir,
    run: RUN,
    modelCaller: async (model, prompt) => {
      captured = { model, prompt };
      return { ok: true, outputText: '## 场景一\n建议A', durationMs: 12 };
    }
  });
  assert.equal(captured.model.id, 'm2');
  assert.match(captured.prompt, /场景一提示词/);
  assert.equal(res.modelName, '测试模型');
  assert.equal(res.counts.scope1, 2);
  assert.equal(res.counts.scope2, 1);
  assert.match(res.advice, /建议A/);
});

test('模型调用失败时抛出可读错误', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'advice-'));
  await saveModels(dataDir, [{ id: 'm2', name: '测试模型', baseUrl: 'https://api.deepseek.com', model: 't', enabled: true }]);
  await assert.rejects(
    generatePromptAdvice({
      dataDir,
      run: RUN,
      modelCaller: async () => ({ ok: false, error: '无法连接 x（ECONNREFUSED）' })
    }),
    /无法连接/
  );
});

test('建议强制基于测试时的两段提示词快照，自定义建议格式也不能漏掉快照', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'advice-snapshot-'));
  await saveModels(dataDir, [{ id: 'judge', name: '测试评委', baseUrl: 'https://api.deepseek.com', model: 't' }]);
  let prompt = '';
  const result = await generatePromptAdvice({ dataDir, run: RUN, template: '分析问题 {issuesJson}',
    modelCaller: async (model, text) => { prompt = text; return { ok: true, outputText: '建议' }; } });
  assert.match(prompt, /场景一提示词/);
  assert.match(prompt, /场景二提示词/);
  assert.match(prompt, /方案A/);
  assert.equal(result.promptScheme.version, 1);
  await assert.rejects(generatePromptAdvice({ dataDir, run: { ...RUN, summary: null },
    modelCaller: async () => { throw new Error('不应调用'); } }), /完成.*评测/);
});
