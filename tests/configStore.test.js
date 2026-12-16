import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadModels, maskModel, saveModels, upsertModel } from '../src/configStore.js';

test('maskModel hides APIKey and APISecret', () => {
  const masked = maskModel({
    id: 'm1',
    name: '测试模型',
    baseUrl: 'https://example.test/v1/chat/completions',
    model: 'demo',
    apiKey: 'sk-1234567890',
    apiSecret: 'secret-abcdef',
    authType: 'bearer',
    timeoutMs: 30000,
    temperature: 0.1,
    enabled: true
  });
  assert.equal(masked.apiKey, 'sk-********90');
  assert.equal(masked.apiSecret, 'se********ef');
});

test('saveModels persists normalized model config locally', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'voice-ai-config-'));
  await saveModels(dataDir, [{
    name: '本机模型',
    baseUrl: 'https://example.test/v1/chat/completions',
    model: 'demo'
  }]);

  const models = await loadModels(dataDir);
  assert.equal(models.length, 1);
  assert.equal(models[0].authType, 'bearer');
  assert.equal(models[0].timeoutMs, 120000);
  assert.equal(models[0].maxTokens, 4000);
  assert.equal(models[0].enabled, true);
});

test('upsertModel keeps saved secrets when edit payload leaves them blank', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'voice-ai-config-'));
  const saved = await upsertModel(dataDir, {
    name: '本机模型',
    baseUrl: 'https://example.test/v1/chat/completions',
    model: 'demo',
    apiKey: 'sk-local-secret',
    apiSecret: 'local-api-secret'
  });

  await upsertModel(dataDir, {
    id: saved.id,
    name: '本机模型2',
    baseUrl: 'https://example.test/v1/chat/completions',
    model: 'demo',
    apiKey: '',
    apiSecret: ''
  });

  const models = await loadModels(dataDir);
  assert.equal(models[0].apiKey, 'sk-local-secret');
  assert.equal(models[0].apiSecret, 'local-api-secret');
});
