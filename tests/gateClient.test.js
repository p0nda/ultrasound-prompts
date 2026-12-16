import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { callCopilotModel } from '../src/modelClient.js';

test('门禁请求携带样例关联键，保留原报告与独立判定', async t => {
  let request;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    request = { headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) };
    res.end(JSON.stringify({ success: true, data: {
      text: '{"findings":"结节","conclusion":""}',
      gate: { stage: 'REPORT_CHECK', available: true, verdict: 'FAIL', passed: false,
        score: 70, coverage: { total: 1, covered: 0, missing: ['8mm'], fabricated: [] } }
    } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await callCopilotModel({ baseUrl: `http://127.0.0.1:${server.address().port}`,
    hospitalSOID: 'test-hospital', traceId: 'rule-id' }, '虚构测试', {
    sceneCode: 'VOICE_REPORT_GENERATE', gateContext: { systemSourceNo: 'UIS', traceId: 'case-1' }
  });
  assert.equal(request.body.traceId, 'case-1');
  assert.equal(request.body.systemSourceNo, 'UIS');
  assert.equal(request.body.hospitalSOID, 'test-hospital');
  assert.equal(request.headers.cpt_trace_id, 'case-1');
  assert.equal(result.ok, true);
  assert.equal(result.outputText, '{"findings":"结节","conclusion":""}');
  assert.equal(result.gate.verdict, 'FAIL');
  assert.deepEqual(result.gate.coverage.missing, ['8mm']);
});

test('门禁关联键缺失时阻止发送，普通直连不受影响', async () => {
  const result = await callCopilotModel({ baseUrl: 'http://127.0.0.1:1' }, '虚构测试', {
    gateContext: { traceId: 'case-1', systemSourceNo: 'UIS' }
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /hospitalSOID/);
});

test('门禁网络超时可结束调用，不遗留等待', async t => {
  const server = http.createServer(() => {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const result = await callCopilotModel({ baseUrl: `http://127.0.0.1:${server.address().port}`,
    hospitalSOID: 'qa', timeoutMs: 30 }, '虚构口述', {
    gateContext: { traceId: 'timeout-case', systemSourceNo: 'UIS' }
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /超时/);
});

test('新协议从顶层读取质控并使用样例追踪头，保留真正的改写前报告', async t => {
  let headers;
  const before = '{"findingsText":"内膜正常","conclusionText":""}';
  const after = '{"findingsText":"内膜厚8mm","conclusionText":""}';
  const server = http.createServer((req, res) => {
    headers = req.headers;
    res.end(JSON.stringify({ success: true, data: { text: after },
      gate: { stage: 'REPORT_CHECK', verdict: 'FAIL', rewriteApplied: true },
      pipeline: [{ stage: 'REPORT_CHECK', response: { success: true, data: { text: before } } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await callCopilotModel({ baseUrl: `http://127.0.0.1:${server.address().port}`,
    hospitalSOID: '1000', traceId: 'rule' }, '虚构测试', {
    gateContext: { traceId: 'sample-new', systemSourceNo: 'UIS' }
  });
  assert.equal(headers.cpt_trace_id, 'sample-new');
  assert.equal(result.beforeReportText, before);
  assert.equal(result.outputText, after);
  assert.equal(result.gate.rewriteApplied, true);
});

test('v0.3.11优先使用reportCompare原稿，保留服务对照并校验最终报告', async t => {
  const compare = { changed: true, draft: { findings: '漏写内膜', conclusion: '' }, final: { findings: '内膜6mm', conclusion: '' } };
  let reply = { success: true, data: { text: JSON.stringify({ findingsText: '内膜6mm', conclusionText: '' }) },
    gate: { verdict: 'FAIL', rewriteApplied: true }, reportCompare: compare };
  const server = http.createServer((req, res) => res.end(JSON.stringify(reply)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const call = () => callCopilotModel({ baseUrl: `http://127.0.0.1:${server.address().port}`, hospitalSOID: '1000', timeoutMs: 1000 }, '虚构测试', {
    sceneCode: 'VOICE_REPORT_GENERATE', gateContext: { traceId: 'compare-test', systemSourceNo: 'UIS' }
  });
  let result = await call();
  assert.deepEqual(JSON.parse(result.beforeReportText), compare.draft);
  assert.deepEqual(result.reportCompare, compare);
  assert.equal(result.reportCompareError, '');
  reply.reportCompare = { ...compare, final: { findings: '不一致的结果', conclusion: '' } };
  result = await call();
  assert.equal(result.ok, true);
  assert.match(result.reportCompareError, /不一致/);
  reply.reportCompare = { changed: true, draft: { findings: 42 }, final: compare.final };
  result = await call();
  assert.match(result.reportCompareError, /格式/);
  assert.equal(result.beforeReportText, '');
});
