import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { callChatModel, callCodeBuddyModel, callModel, resolveChatCompletionsUrl, resolveCodeBuddyUrl } from '../src/modelClient.js';

test('callChatModel reads OpenAI compatible response', async () => {
  const server = http.createServer(async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, 'Bearer sk-test');
    const body = JSON.parse(await readRequestBody(req));
    assert.equal(body.max_tokens, 2000);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"findings":"ok","conclusion":"ok"}' } }] }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callChatModel({
    baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
    model: 'demo',
    apiKey: 'sk-test',
    apiSecret: '',
    authType: 'bearer',
    timeoutMs: 30000,
    temperature: 0.1
  }, '提示词');

  assert.equal(result.ok, true);
  assert.equal(result.outputText, '{"findings":"ok","conclusion":"ok"}');
  await new Promise(resolve => server.close(resolve));
});

test('callChatModel allows per-call max token override', async () => {
  let requestBody;
  const server = http.createServer(async (req, res) => {
    requestBody = JSON.parse(await readRequestBody(req));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  await callChatModel({
    baseUrl: `http://127.0.0.1:${port}`,
    model: 'demo',
    apiKey: '',
    apiSecret: '',
    authType: 'none',
    timeoutMs: 30000,
    maxTokens: 1000,
    temperature: 0.1
  }, '提示词', { maxTokens: 3000 });

  assert.equal(requestBody.max_tokens, 3000);
  await new Promise(resolve => server.close(resolve));
});

test('callChatModel disables thinking when thinkingLevel is configured', async () => {
  let requestBody;
  const server = http.createServer(async (req, res) => {
    requestBody = JSON.parse(await readRequestBody(req));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"findings":"ok","conclusion":"ok"}' } }] }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  await callChatModel({
    name: 'deepseek',
    baseUrl: `http://127.0.0.1:${port}`,
    model: 'deepseek-v4-flash',
    apiKey: 'sk-test',
    apiSecret: '',
    authType: 'bearer',
    timeoutMs: 30000,
    maxTokens: 2000,
    temperature: 0.1,
    thinkingLevel: 'disabled'
  }, '提示词');

  assert.deepEqual(requestBody.thinking, { type: 'disabled' });
  await new Promise(resolve => server.close(resolve));
});

test('callChatModel does not send thinking to third-party gateways by default', async () => {
  let requestBody;
  const server = http.createServer(async (req, res) => {
    requestBody = JSON.parse(await readRequestBody(req));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  await callChatModel({
    name: '院内网关',
    baseUrl: `http://127.0.0.1:${port}`,
    model: 'deepseek-v4-flash-0731',
    apiKey: 'sk-test',
    apiSecret: '',
    authType: 'bearer',
    timeoutMs: 30000,
    maxTokens: 2000,
    temperature: 0.1
  }, '提示词');

  assert.equal(requestBody.thinking, undefined);
  await new Promise(resolve => server.close(resolve));
});

test('callChatModel reports empty content when model only returns reasoning', async () => {
  const server = http.createServer(async (req, res) => {
    await readRequestBody(req);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '', reasoning_content: '思考中…' } }] }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callChatModel({
    baseUrl: `http://127.0.0.1:${port}`,
    model: 'demo',
    apiKey: '',
    apiSecret: '',
    authType: 'none',
    timeoutMs: 30000,
    maxTokens: 2000,
    temperature: 0.1
  }, '提示词');

  assert.equal(result.ok, false);
  assert.match(result.error, /正文为空/);
  await new Promise(resolve => server.close(resolve));
});

test('resolveChatCompletionsUrl accepts base url and full endpoint', () => {
  assert.equal(resolveChatCompletionsUrl('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
  assert.equal(resolveChatCompletionsUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(resolveChatCompletionsUrl('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/chat/completions');
});

test('resolveCodeBuddyUrl accepts base url and full endpoint', () => {
  assert.equal(resolveCodeBuddyUrl('https://www.codebuddy.cn'), 'https://www.codebuddy.cn/v2/chat/completions');
  assert.equal(resolveCodeBuddyUrl('https://www.codebuddy.cn/v2'), 'https://www.codebuddy.cn/v2/chat/completions');
  assert.equal(resolveCodeBuddyUrl('https://www.codebuddy.cn/v2/chat/completions'), 'https://www.codebuddy.cn/v2/chat/completions');
});

test('callCodeBuddyModel 强制流式并拼接 SSE 正文', async () => {
  let requestBody;
  const server = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ck-test');
    assert.equal(req.headers['x-api-key'], 'ck-test');
    requestBody = JSON.parse(await readRequestBody(req));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '你' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '好' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callCodeBuddyModel({
    baseUrl: `http://127.0.0.1:${port}`,
    model: 'glm-5.3',
    apiKey: 'ck-test',
    authType: 'bearer',
    timeoutMs: 30000,
    maxTokens: 8000,
    temperature: 0.3
  }, '提示词');

  assert.equal(requestBody.stream, true, '该接口只接受流式，必须带 stream:true');
  assert.equal(requestBody.max_tokens, 8000);
  assert.equal(requestBody.messages[0].role, 'system', '请求体必须包含 system 消息');
  assert.equal(requestBody.messages[1].content, '提示词');
  assert.equal(result.ok, true);
  assert.equal(result.outputText, '你好');
  await new Promise(resolve => server.close(resolve));
});

test('callModel dispatches codebuddy adapter', async () => {
  const server = http.createServer(async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();

  const result = await callModel({
    adapter: 'codebuddy',
    baseUrl: `http://127.0.0.1:${port}`,
    model: 'glm-5.3',
    apiKey: 'ck-test',
    authType: 'bearer',
    timeoutMs: 30000,
    maxTokens: 1000,
    temperature: 0.3
  }, '提示词');

  assert.equal(result.ok, true);
  assert.equal(result.outputText, 'ok');
  await new Promise(resolve => server.close(resolve));
});

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8');
}
