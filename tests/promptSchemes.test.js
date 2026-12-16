import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveScenarios } from '../src/lab/labStore.js';
import * as schemes from '../src/lab/promptSchemes.js';

const input = name => ({ name,
  scenario1: { promptTemplate: `${name} 修正 {voiceInfo}`, modelId: 'm1' },
  scenario2: { promptTemplate: `${name} 报告 {voiceInfo}`, modelId: 'm2', templateId: 't1' }
});

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'prompt-schemes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await saveScenarios(dir, input('原有'));
  return dir;
}

test('旧提示词作为默认方案保留，新建、另存与修改互不覆盖', async t => {
  const dir = await fixture(t);
  const defaults = await schemes.listPromptSchemes(dir);
  assert.equal(defaults[0].name, '默认方案');
  assert.equal(defaults[0].scenario1.promptTemplate, '原有 修正 {voiceInfo}');
  const a = await schemes.savePromptScheme(dir, input('方案A'));
  const b = await schemes.savePromptScheme(dir, { ...a, id: undefined, name: '方案B' });
  await schemes.savePromptScheme(dir, { ...a, scenario1: { ...a.scenario1, promptTemplate: '新版 {voiceInfo}' } });
  const saved = await schemes.listPromptSchemes(dir);
  assert.equal(saved.length, 3);
  assert.equal(saved.find(s => s.id === b.id).scenario1.promptTemplate, '方案A 修正 {voiceInfo}');
  assert.equal(saved.find(s => s.id === a.id).version, 2);
  assert.equal(saved[0].scenario1.promptTemplate, '原有 修正 {voiceInfo}');
});

test('方案拒绝空名称、超长名称、重名、缺少输入字段和过期覆盖', async t => {
  const dir = await fixture(t);
  for (const name of ['', ' '.repeat(5), 'a'.repeat(101)]) {
    await assert.rejects(schemes.savePromptScheme(dir, input(name)), /名称/);
  }
  await assert.rejects(schemes.savePromptScheme(dir, { ...input('错'), scenario1: { promptTemplate: '无输入' } }), /voiceInfo/);
  await assert.rejects(schemes.savePromptScheme(dir, { ...input('错'), scenario2: { promptTemplate: '报告 缺口述字段' } }), /voiceInfo|structuredData/);
  const s2Ok = await schemes.savePromptScheme(dir, { ...input('结构化方案'), scenario2: { promptTemplate: '报告 {structuredData}' } });
  assert.equal(s2Ok.scenario2.promptTemplate, '报告 {structuredData}');
  const a = await schemes.savePromptScheme(dir, input('方案A'));
  await assert.rejects(schemes.savePromptScheme(dir, input(' 方案A ')), /名称.*存在/);
  await schemes.savePromptScheme(dir, a);
  await assert.rejects(schemes.savePromptScheme(dir, a), /已.*修改/);
});

test('同时保存两套方案不会丢失，重复创建同名只成功一次', async t => {
  const dir = await fixture(t);
  await Promise.all(['A', 'B'].map(name => schemes.savePromptScheme(dir, input(name))));
  assert.equal((await schemes.listPromptSchemes(dir)).length, 3);
  const results = await Promise.allSettled([1, 2].map(() => schemes.savePromptScheme(dir, input('重复'))));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
});
