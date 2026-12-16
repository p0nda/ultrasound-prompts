import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateVoiceCases } from '../src/lab/voiceGen.js';
import { getVoiceBatch, saveReportBatch, saveVoiceBatch } from '../src/lab/labStore.js';
import { saveModels } from '../src/configStore.js';

const PROMPT = '把报告改写成口述：{finalReport}';

async function setup() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'voicegen-'));
  await saveModels(dataDir, [{
    id: 'm1',
    name: '测试模型',
    baseUrl: 'http://127.0.0.1:1',
    model: 'test',
    apiKey: 'k',
    authType: 'none',
    timeoutMs: 1000,
    maxTokens: 100,
    temperature: 0.1,
    enabled: true
  }]);
  await saveReportBatch(dataDir, {
    id: 'rb1',
    name: '院内报告批次',
    reportColumn: '检查所见',
    reports: [
      { rowNumber: 2, reportText: '报告A' },
      { rowNumber: 3, reportText: '报告B' },
      { rowNumber: 4, reportText: '报告C' }
    ]
  });
  return dataDir;
}

test('全量生成：逐条把报告渲染进提示词并落盘', async () => {
  const dataDir = await setup();
  const seen = [];
  const batch = await generateVoiceCases({
    dataDir,
    reportBatchId: 'rb1',
    modelId: 'm1',
    promptTemplate: PROMPT,
    voiceBatchId: 'v1',
    name: '测试批次',
    modelCaller: async (model, prompt) => {
      seen.push(prompt);
      return { ok: true, outputText: `口述-${prompt.slice(-2)}`, durationMs: 1 };
    }
  });
  assert.equal(batch.cases.length, 3);
  assert.equal(batch.cases.every(item => item.status === '成功'), true);
  assert.deepEqual(seen, [
    '把报告改写成口述：报告A',
    '把报告改写成口述：报告B',
    '把报告改写成口述：报告C'
  ]);
  assert.equal((await getVoiceBatch(dataDir, 'v1')).name, '测试批次');
});

// 需求：口述样例不符合要求时，调整提示词后重新生成。
// 重新生成可以复用同一个批次（不产生新批次），且支持只补跑失败项。
test('重新生成（keepCases）：保留已成功的样例，只重跑失败与缺失的', async () => {
  const dataDir = await setup();
  await saveVoiceBatch(dataDir, {
    id: 'v2',
    name: '上一轮结果',
    reportBatchId: 'rb1',
    modelId: 'm1',
    promptTemplate: PROMPT,
    cases: [
      { id: 'c1', sourceRow: 2, finalReport: '报告A', voiceText: '已成功的口述', status: '成功' },
      { id: 'c2', sourceRow: 3, finalReport: '报告B', voiceText: '', status: '失败', error: '调用失败' }
    ]
  });
  const previous = await getVoiceBatch(dataDir, 'v2');
  const calls = [];
  const batch = await generateVoiceCases({
    dataDir,
    reportBatchId: 'rb1',
    modelId: 'm1',
    promptTemplate: PROMPT,
    voiceBatchId: 'v2',
    keepCases: previous.cases,
    modelCaller: async (model, prompt) => {
      calls.push(prompt);
      return { ok: true, outputText: '重跑结果', durationMs: 1 };
    }
  });
  // 只重跑：失败的 row3 + 缺失的 row4，已成功的 row2 不再调用模型
  assert.deepEqual(calls, ['把报告改写成口述：报告B', '把报告改写成口述：报告C']);
  assert.equal(batch.cases.length, 3);
  assert.equal(batch.cases.find(item => item.sourceRow === 2).voiceText, '已成功的口述');
  assert.equal(batch.cases.every(item => item.status === '成功'), true);
});

test('不传 keepCases 时重新生成会整批重跑（覆盖旧结果）', async () => {
  const dataDir = await setup();
  await saveVoiceBatch(dataDir, {
    id: 'v3',
    name: '上一轮结果',
    reportBatchId: 'rb1',
    modelId: 'm1',
    promptTemplate: PROMPT,
    cases: [{ id: 'c1', sourceRow: 2, finalReport: '报告A', voiceText: '旧口述', status: '成功' }]
  });
  const calls = [];
  const batch = await generateVoiceCases({
    dataDir,
    reportBatchId: 'rb1',
    modelId: 'm1',
    promptTemplate: '新提示词：{finalReport}',
    voiceBatchId: 'v3',
    keepCases: [],
    modelCaller: async (model, prompt) => {
      calls.push(prompt);
      return { ok: true, outputText: '新口述', durationMs: 1 };
    }
  });
  assert.equal(calls.length, 3, '全部 3 条都要重跑');
  assert.equal(batch.cases.length, 3);
  assert.equal(batch.cases.some(item => item.voiceText === '旧口述'), false);
  assert.equal(batch.promptTemplate, '新提示词：{finalReport}');
});

test('模型返回为空时记为失败并带上原因', async () => {
  const dataDir = await setup();
  const batch = await generateVoiceCases({
    dataDir,
    reportBatchId: 'rb1',
    modelId: 'm1',
    promptTemplate: PROMPT,
    voiceBatchId: 'v4',
    modelCaller: async () => ({ ok: true, outputText: '   ', durationMs: 1 })
  });
  assert.equal(batch.cases.every(item => item.status === '失败'), true);
  assert.equal(batch.cases[0].error, '模型返回为空');
});
