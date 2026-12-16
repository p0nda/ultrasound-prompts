import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from '../src/server.js';
import { saveLabRun } from '../src/lab/labStore.js';
import { listWorksheets, parseWorkbookGeneric } from '../src/lab/labWorkbook.js';
import { saveModels } from '../src/configStore.js';
import { saveVoiceBatch } from '../src/lab/labStore.js';

test('历史记录与导出保留独立门禁报告及不可用原因', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'gate-api-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const server = createServer({ dataDir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  await saveLabRun(dataDir, { id: 'run-export', gateSettings: { enabled: true },
    gateSummary: { total: 1, available: 0 }, results: [{ rowNumber: 2,
      originalVoice: '虚构口述', scenario2Output: '直连报告', gateEvaluation: {
        status: '门禁不可用', reason: 'clean_speech_not_captured', reportText: '代理报告',
        reportCompare: { changed: true, draft: { findings: '门禁前原报告', conclusion: '' }, final: { findings: '代理报告', conclusion: '' } }, comparisonSource: 'reportCompare',
        beforeReportText: '门禁前原报告', improvement: { verdict: '无法判断', reason: '缺少质控', status: 'unavailable' },
        gate: { available: false }, localIssues: []
      } }] });
  const detail = await (await fetch(`${url}/api/lab/runs/run-export`)).json();
  assert.equal(detail.run.results[0].gateEvaluation.reportText, '代理报告');
  const response = await fetch(`${url}/api/lab/runs/run-export/export`);
  assert.equal(response.status, 200);
  const buffer = Buffer.from(await response.arrayBuffer());
  assert.ok(listWorksheets(buffer).includes('门禁对照'));
  const sheet = parseWorkbookGeneric(buffer, 3);
  assert.ok(JSON.stringify(sheet.rows).includes('clean_speech_not_captured'));
  assert.ok(JSON.stringify(sheet.rows).includes('直连报告'));
  assert.ok(JSON.stringify(sheet.rows).includes('代理报告'));
  assert.ok(JSON.stringify(sheet.rows).includes('门禁前原报告'));
  assert.ok(JSON.stringify(sheet.rows).includes('缺少质控'));
  assert.ok(JSON.stringify(sheet.rows).includes('reportCompare'));
  assert.ok(JSON.stringify(sheet.rows).includes('已改动'));
});

test('启动 API 传递门禁设置并在不兼容模型时明确拒绝', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'gate-api-start-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await saveModels(dataDir, [{ id: 'm', name: 'qa', adapter: 'openai', model: 'qa', baseUrl: 'http://127.0.0.1:9' }]);
  const batch = await saveVoiceBatch(dataDir, { cases: [{ sourceRow: 2, voiceText: '虚构口述', status: '成功' }] });
  const server = createServer({ dataDir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/lab/runs`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      voiceBatchId: batch.id, scenario1: { modelId: 'm', promptTemplate: '{voiceInfo}' },
      scenario2: { modelId: 'm', promptTemplate: '{voiceInfo}' },
      gateSettings: { enabled: true, baseUrl: 'http://127.0.0.1:10' }
    })
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Copilot/);
});
