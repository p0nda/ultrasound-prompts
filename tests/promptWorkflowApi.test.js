import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { saveModels } from '../src/configStore.js';
import { saveVoiceBatch, saveLabRun, saveLabProgress } from '../src/lab/labStore.js';
import { parseWorkbookGeneric } from '../src/lab/labWorkbook.js';

async function fixture(t, holdJudge = false) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'prompt-workflow-api-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const calls = [];
  let releaseJudge;
  const gate = new Promise(resolve => { releaseJudge = resolve; });
  let judgeStarted;
  const judging = new Promise(resolve => { judgeStarted = resolve; });
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    if (body.model === 'judge' && holdJudge) { judgeStarted(); await gate; }
    const content = body.model === 'judge'
      ? '{"cases":[{"rowNumber":2,"issues":[{"scope":"场景二","type":"信息丢失","description":"模型检出的问题"}]}]}'
      : '{"processed_text":"修正口述","findings":"生成报告","conclusion":""}';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  await saveModels(dataDir, ['inside', 'judge'].map(id => ({ id, name: id, model: id,
    baseUrl: `http://127.0.0.1:${upstream.address().port}`, authType: 'none' })));
  const batch = await saveVoiceBatch(dataDir, { cases: [{ sourceRow: 2, voiceText: '虚构口述', finalReport: '虚构报告', status: '成功' }] });
  const server = createServer({ dataDir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const request = async (route, body, method = 'POST') => {
    const res = await fetch(url + route, body === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  return { dataDir, url, calls, request, voiceBatchId: batch.id, releaseJudge, judging };
}

const schemeInput = { name: '妇科方案A',
  scenario1: { modelId: 'inside', promptTemplate: '修正A {voiceInfo}' },
  scenario2: { modelId: 'inside', promptTemplate: '报告A {voiceInfo}' }
};

test('API 从命名方案启动两阶段测试，历史和导出保留选择及模型统计', async t => {
  const { request, voiceBatchId, calls, url } = await fixture(t);
  const saved = await request('/api/lab/prompt-schemes', schemeInput);
  assert.equal(saved.status, 200);
  const scheme = saved.data.scheme;
  const started = await request('/api/lab/runs', { voiceBatchId, promptSchemeId: scheme.id, analysisModelId: 'judge' });
  assert.equal(started.status, 200);
  const id = started.data.runId;
  let result;
  for (let n = 0; n < 200; n++) {
    result = await request(`/api/lab/runs/${id}`);
    if (result.data.run?.analysis?.status === 'completed') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(result.data.run.analysis.status, 'completed');
  assert.equal(result.data.run.summary.issueRate, '100%');
  assert.equal(result.data.run.promptScheme.name, '妇科方案A');
  assert.deepEqual(calls.map(c => c.model), ['inside', 'inside', 'judge', 'judge']);
  await request('/api/lab/prompt-schemes', { ...scheme, scenario1: { ...scheme.scenario1, promptTemplate: '修正B {voiceInfo}' } });
  const history = await request(`/api/lab/runs/${id}`);
  assert.equal(history.data.run.scenario1.promptTemplate, '修正A {voiceInfo}');
  const list = await request('/api/lab/runs');
  assert.equal(list.data.runs[0].promptScheme.version, 1);
  const buffer = Buffer.from(await (await fetch(`${url}/api/lab/runs/${id}/export`)).arrayBuffer());
  const sheet = JSON.stringify(parseWorkbookGeneric(buffer, 2));
  assert.match(sheet, /妇科方案A/);
  assert.match(sheet, /100%/);
  assert.match(sheet, /修正A/);
});

test('不存在的方案拒绝启动；旧规则和待评测记录不进入总览或导出统计', async t => {
  const { request, voiceBatchId, calls, dataDir, url } = await fixture(t);
  const missing = await request('/api/lab/runs', { voiceBatchId, promptSchemeId: 'missing', analysisModelId: 'judge' });
  assert.equal(missing.status, 400);
  assert.equal(calls.length, 0);
  const old = { id: 'old', status: 'completed', caseCount: 1, results: [{ rowNumber: 2, issuesSource: 'rule', issues: [{ description: '规则误报' }] }],
    summary: { source: 'rule', casesWithIssue: 1, issueRate: '100%', scopeCount: { 场景一: 1 } } };
  await saveLabRun(dataDir, old); await saveLabProgress(dataDir, old);
  const overview = await request('/api/lab/history/overview');
  assert.equal(overview.data.overview.casesWithIssue, 0);
  const buffer = Buffer.from(await (await fetch(`${url}/api/lab/runs/old/export`)).arrayBuffer());
  const summary = JSON.stringify(parseWorkbookGeneric(buffer, 2));
  assert.doesNotMatch(summary, /100%/);
  assert.match(summary, /待重新评测/);
  const advice = await request('/api/lab/runs/old/advice', { modelId: 'judge' });
  assert.equal(advice.status, 400);
  assert.equal(calls.length, 0);
});

test('自动评测进行中拒绝重复评测、删除和生成建议，进度不发布占比', { timeout: 5000 }, async t => {
  const { request, voiceBatchId, releaseJudge, judging } = await fixture(t, true);
  const saved = await request('/api/lab/prompt-schemes', schemeInput);
  const started = await request('/api/lab/runs', { voiceBatchId, promptSchemeId: saved.data.scheme.id, analysisModelId: 'judge' });
  const route = `/api/lab/runs/${started.data.runId}`;
  try {
    await judging;
    const progress = await request(route + '/progress');
    assert.equal(progress.data.analyzing, true);
    assert.equal(progress.data.run.summary, null);
    assert.equal((await request(route + '/analyze', { modelId: 'judge' })).status, 409);
    assert.equal((await request(route, {}, 'DELETE')).status, 409);
    assert.equal((await request(route + '/advice', { modelId: 'judge' })).status, 400);
  } finally { releaseJudge(); }
  for (let n = 0; n < 200; n++) {
    if (!(await request(route + '/progress')).data.running) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('自动评测未结束');
});
