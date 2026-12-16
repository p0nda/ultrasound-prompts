import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { callCopilotModel, parseCustomHeaders, resolveCopilotUrl } from '../src/modelClient.js';
import { parseReportResult } from '../src/lab/labCompare.js';

/**
 * 依据 voice-ai-copilot-api-examples.md（直连 Copilot 平台）：
 * - POST {地址}/api/v1/copilot/prompt
 * - 场景由请求头 wx-scene-code 选择；鉴权走 wx-user-id / wx-biz-code / wx-api-key
 * - 请求体只含 hospitalSOID 与 parameters
 * - 成功判据是 success === true；data.text 需二次解析
 */

function createMockCopilotServer(onRequest) {
  return http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    if (onRequest) onRequest({ url: req.url, headers: req.headers, body });
    const scene = req.headers['wx-scene-code'];
    const text = scene === 'SPEECH_TO_TEXT'
      ? JSON.stringify({ processed_text: '甲状腺右叶见低回声结节，大小约8×5毫米。' })
      : JSON.stringify({ findingsText: '甲状腺右叶见低回声结节。', biopsyText: '', conclusionText: '甲状腺右叶结节。' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: '成功', data: { text } }));
  });
}

const baseModel = port => ({
  adapter: 'copilot',
  baseUrl: `http://127.0.0.1:${port}`,
  hospitalSOID: '1000001234',
  wxUserId: '2',
  wxBizCode: 'WiNEX_PACS',
  wxApiKey: 'st-test-key==',
  traceId: 'RULE-001',
  authType: 'none',
  timeoutMs: 10000
});

test('resolveCopilotUrl 拼接直连入口路径', () => {
  assert.equal(resolveCopilotUrl('http://127.0.0.1:5894'), 'http://127.0.0.1:5894/api/v1/copilot/prompt');
  assert.equal(resolveCopilotUrl('http://127.0.0.1:5894/'), 'http://127.0.0.1:5894/api/v1/copilot/prompt');
  assert.equal(resolveCopilotUrl('http://127.0.0.1:5894/api/v1'), 'http://127.0.0.1:5894/api/v1/copilot/prompt');
  assert.equal(
    resolveCopilotUrl('http://127.0.0.1:5894/api/v1/copilot/prompt'),
    'http://127.0.0.1:5894/api/v1/copilot/prompt'
  );
});

test('parseCustomHeaders 解析每行 Key: Value 并忽略注释', () => {
  assert.deepEqual(parseCustomHeaders('X-Extra: abc\n# 注释\nCookie: k=v'), { 'X-Extra': 'abc', Cookie: 'k=v' });
});

test('callCopilotModel 按文档构造请求头、请求体与路径', async () => {
  let captured = null;
  const server = createMockCopilotServer(info => { captured = info; });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callCopilotModel(baseModel(port), '请修正以下超声口述文本……', { sceneCode: 'SPEECH_TO_TEXT' });

  assert.equal(captured.url, '/api/v1/copilot/prompt');
  assert.equal(captured.headers['wx-user-id'], '2');
  assert.equal(captured.headers['wx-biz-code'], 'WiNEX_PACS');
  assert.equal(captured.headers['wx-scene-code'], 'SPEECH_TO_TEXT');
  assert.equal(captured.headers['wx-api-key'], 'st-test-key==');
  assert.equal(captured.headers['cpt_trace_id'], 'RULE-001');

  // 请求体只含 hospitalSOID 与 parameters
  assert.deepEqual(Object.keys(captured.body).sort(), ['hospitalSOID', 'parameters']);
  assert.equal(captured.body.hospitalSOID, '1000001234');
  assert.deepEqual(Object.keys(captured.body.parameters), ['speech_to_text']);
  assert.equal(captured.body.parameters.speech_to_text, '请修正以下超声口述文本……');

  assert.equal(result.ok, true);
  assert.equal(result.httpStatus, 200);
  assert.equal(JSON.parse(result.outputText).processed_text.startsWith('甲状腺右叶'), true);
  await new Promise(resolve => server.close(resolve));
});

test('callCopilotModel 报告生成场景切换 wx-scene-code 与参数键', async () => {
  let captured = null;
  const server = createMockCopilotServer(info => { captured = info; });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callCopilotModel(baseModel(port), '生成报告提示词', { sceneCode: 'VOICE_REPORT_GENERATE' });

  assert.equal(captured.headers['wx-scene-code'], 'VOICE_REPORT_GENERATE');
  assert.deepEqual(Object.keys(captured.body.parameters), ['ai_report_generation']);
  assert.equal(result.ok, true);

  const parsed = parseReportResult(result.outputText);
  assert.equal(parsed.findings, '甲状腺右叶见低回声结节。');
  assert.equal(parsed.conclusion, '甲状腺右叶结节。');
  assert.equal(parsed.biopsy, '');
  await new Promise(resolve => server.close(resolve));
});

test('callCopilotModel 以 success 作为成功判据（false 判为失败）', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: '规则未配置', data: null }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callCopilotModel(baseModel(port), 'x', { sceneCode: 'SPEECH_TO_TEXT' });

  assert.equal(result.ok, false);
  assert.match(result.error, /success=false/);
  assert.match(result.error, /规则未配置/);
  await new Promise(resolve => server.close(resolve));
});

test('callCopilotModel 识别 HTTP 失败与非法 JSON', async () => {
  const badServer = http.createServer((req, res) => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('Bad Gateway');
  });
  await new Promise(resolve => badServer.listen(0, resolve));
  let { port } = badServer.address();
  const r1 = await callCopilotModel(baseModel(port), 'x', { sceneCode: 'SPEECH_TO_TEXT' });
  assert.equal(r1.ok, false);
  assert.match(r1.error, /HTTP 502/);
  await new Promise(resolve => badServer.close(resolve));

  const jsonServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('<html>not json</html>');
  });
  await new Promise(resolve => jsonServer.listen(0, resolve));
  port = jsonServer.address().port;
  const r2 = await callCopilotModel(baseModel(port), 'x', { sceneCode: 'SPEECH_TO_TEXT' });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /不是合法 JSON/);
  await new Promise(resolve => jsonServer.close(resolve));
});

test('callCopilotModel 自定义请求头可覆盖默认头', async () => {
  let captured = null;
  const server = createMockCopilotServer(info => { captured = info; });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  await callCopilotModel(
    { ...baseModel(port), wxApiKey: '', customHeaders: 'wx-api-key: st-override==\nX-Extra: 1' },
    'x',
    { sceneCode: 'SPEECH_TO_TEXT' }
  );

  assert.equal(captured.headers['wx-api-key'], 'st-override==');
  assert.equal(captured.headers['x-extra'], '1');
  await new Promise(resolve => server.close(resolve));
});

test('parseReportResult 优先使用新字段 findingsText/conclusionText', () => {
  const parsed = parseReportResult(JSON.stringify({
    findingsText: '所见内容',
    biopsyText: '',
    conclusionText: '结论内容',
    findings: '旧字段不应被采用',
    conclusion: '旧结论'
  }));
  assert.equal(parsed.findings, '所见内容');
  assert.equal(parsed.conclusion, '结论内容');
  assert.equal(parsed.biopsy, '');
});

test('parseReportResult 兼容旧字段 findings/conclusion', () => {
  const parsed = parseReportResult(JSON.stringify({ findings: '旧所见', conclusion: '旧结论' }));
  assert.equal(parsed.findings, '旧所见');
  assert.equal(parsed.conclusion, '旧结论');
});
