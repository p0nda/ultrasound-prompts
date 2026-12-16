import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  deleteLabRun,
  deleteReportBatch,
  deleteVoiceBatch,
  getReportBatch,
  getVoiceBatch,
  listLabRuns,
  listReportBatches,
  listVoiceBatches,
  loadLabProgress,
  loadLabRun,
  loadScenarios,
  loadVoiceRules,
  markInterruptedLabRuns,
  saveLabProgress,
  saveLabRun,
  saveReportBatch,
  saveScenarios,
  saveVoiceBatch,
  saveVoiceRules
} from '../src/lab/labStore.js';

async function withTempDataDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'lab-store-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('历史报告批次可保存、读取、列出、删除', async () => {
  await withTempDataDir(async dataDir => {
    const batch = await saveReportBatch(dataDir, {
      name: '测试批次',
      filename: 'a.xlsx',
      reportColumn: '超声报告',
      reports: [{ rowNumber: 2, reportText: '报告一' }, { rowNumber: 3, reportText: '报告二' }]
    });
    assert.equal(batch.totalRows, 2);

    const loaded = await getReportBatch(dataDir, batch.id);
    assert.equal(loaded.reports.length, 2);

    const list = await listReportBatches(dataDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].reportColumn, '超声报告');

    await deleteReportBatch(dataDir, batch.id);
    assert.equal((await listReportBatches(dataDir)).length, 0);
  });
});

test('口述样例批次保留成功/失败计数', async () => {
  await withTempDataDir(async dataDir => {
    const batch = await saveVoiceBatch(dataDir, {
      name: '口述批次',
      reportBatchId: 'r1',
      cases: [
        { id: 'c1', sourceRow: 2, finalReport: 'a', voiceText: '口述一', status: '成功' },
        { id: 'c2', sourceRow: 3, finalReport: 'b', voiceText: '', status: '失败' }
      ]
    });
    const list = await listVoiceBatches(dataDir);
    assert.equal(list[0].total, 2);
    assert.equal(list[0].success, 1);
    assert.equal(list[0].failed, 1);
    assert.equal(list[0].hasVoice, 1);

    const loaded = await getVoiceBatch(dataDir, batch.id);
    assert.equal(loaded.cases.length, 2);
    await deleteVoiceBatch(dataDir, batch.id);
    assert.equal((await listVoiceBatches(dataDir)).length, 0);
  });
});

test('口述规则与场景配置可持久化', async () => {
  await withTempDataDir(async dataDir => {
    const defaults = await loadVoiceRules(dataDir);
    assert.ok(defaults.promptTemplate.includes('{finalReport}'));

    await saveVoiceRules(dataDir, { promptTemplate: '自定义规则 {finalReport}' });
    assert.equal((await loadVoiceRules(dataDir)).promptTemplate, '自定义规则 {finalReport}');

    const scenarios = await loadScenarios(dataDir);
    assert.equal(scenarios.scenario1.name, '语音转文字修正');
    assert.equal(scenarios.scenario2.name, '生成报告');

    await saveScenarios(dataDir, {
      scenario1: { name: '语音转文字修正', promptTemplate: 'p1', modelId: 'm1' },
      scenario2: { name: '生成报告', promptTemplate: 'p2', modelId: 'm2', templateId: 't1' }
    });
    const saved = await loadScenarios(dataDir);
    assert.equal(saved.scenario1.promptTemplate, 'p1');
    assert.equal(saved.scenario2.templateId, 't1');
  });
});

test('测试记录持久化，重启后仍可读', async () => {
  await withTempDataDir(async dataDir => {
    const run = {
      id: 'run-1',
      name: '记录一',
      status: 'completed',
      caseCount: 2,
      startedAt: '2026-09-11T02:00:00.000Z',
      finishedAt: '2026-09-11T02:01:00.000Z',
      scenario1: { name: 'A', modelName: 'm1' },
      scenario2: { name: 'B', modelName: 'm2', templateName: 'T' },
      voiceBatchId: 'v1',
      voiceBatchName: '口述一',
      results: [{ rowNumber: 2 }],
      summary: { total: 2, issueRate: '50%' },
      progress: { totalCases: 2, completedCases: 2 }
    };
    await saveLabRun(dataDir, run);
    await saveLabProgress(dataDir, run);

    const listed = await listLabRuns(dataDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].status, 'completed');
    assert.equal(listed[0].scenario2ModelName, 'm2');
    assert.equal(listed[0].templateName, 'T');
    assert.equal(listed[0].summary.issueRate, '50%');

    const loaded = await loadLabRun(dataDir, 'run-1');
    assert.equal(loaded.results.length, 1);

    await deleteLabRun(dataDir, 'run-1');
    assert.equal((await listLabRuns(dataDir)).length, 0);
  });
});

test('服务启动时把 running 记录标记为 interrupted 且保留已完成的进度', async () => {
  await withTempDataDir(async dataDir => {
    const run = {
      id: 'run-zombie',
      name: '未完成任务',
      status: 'running',
      caseCount: 5,
      startedAt: '2026-09-11T02:00:00.000Z',
      finishedAt: null,
      error: '',
      scenario1: { name: 'A', modelName: 'm1' },
      scenario2: { name: 'B', modelName: 'm2' },
      voiceBatchId: 'v1',
      voiceBatchName: '口述一',
      results: [{ rowNumber: 2 }, { rowNumber: 3 }],
      summary: null,
      progress: { totalCases: 5, completedCases: 2, currentCase: 3 }
    };
    await saveLabRun(dataDir, run);
    await saveLabProgress(dataDir, run);

    const count = await markInterruptedLabRuns(dataDir);
    assert.equal(count, 1);

    const progress = await loadLabProgress(dataDir, 'run-zombie');
    assert.equal(progress.status, 'interrupted');
    assert.match(progress.error, /继续测试/);
    assert.equal(progress.progress.completedCases, 2);

    const full = await loadLabRun(dataDir, 'run-zombie');
    assert.equal(full.status, 'interrupted');
    assert.equal(full.results.length, 2);
  });
});
