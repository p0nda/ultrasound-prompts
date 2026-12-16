import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MISSING, readJsonFile, writeJsonFile } from '../src/jsonFile.js';
import {
  DEFAULT_VOICE_RULE_PROMPT,
  deleteVoiceTemplate,
  listVoiceTemplates,
  loadVoiceRules,
  saveVoiceBatch,
  saveVoiceRules,
  saveVoiceTemplate,
  voiceBatchSummary
} from '../src/lab/labStore.js';

const templatesFile = dir => path.join(dir, 'lab', 'voice-templates.json');

/** legacyPrompt 给了就模拟「升级前已有单套规则」的现场 */
async function fixture(t, legacyPrompt) {
  const dir = await mkdtemp(path.join(tmpdir(), 'voice-templates-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  if (legacyPrompt !== undefined) {
    await writeJsonFile(path.join(dir, 'lab', 'voice-rules.json'), {
      promptTemplate: legacyPrompt,
      updatedAt: '2026-09-01T00:00:00.000Z'
    });
  }
  return dir;
}

const input = name => ({ name, promptTemplate: `${name} 规则 {finalReport}` });

test('原有单套规则保留为「默认模板」，只读时不落盘', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  const list = await listVoiceTemplates(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'default');
  assert.equal(list[0].name, '默认模板');
  assert.equal(list[0].promptTemplate, '旧规则 {finalReport}');
  assert.equal(list[0].updatedAt, '2026-09-01T00:00:00.000Z');
  // 只是读取，不应该凭空写文件
  assert.equal(await readJsonFile(templatesFile(dir), MISSING), MISSING);
  // 旧的兼容接口读到的就是默认模板
  assert.equal((await loadVoiceRules(dir)).promptTemplate, '旧规则 {finalReport}');
});

test('没有旧规则时默认模板用系统内置提示词', async t => {
  const dir = await fixture(t);
  const list = await listVoiceTemplates(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].promptTemplate, DEFAULT_VOICE_RULE_PROMPT);
  assert.ok(list[0].promptTemplate.includes('{finalReport}'));
});

test('保存后写入文件，重启（重新读取）仍能拿到全部模板', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  await saveVoiceTemplate(dir, input('子宫肌瘤'));
  await saveVoiceTemplate(dir, input('红房子'));

  const onDisk = await readJsonFile(templatesFile(dir), MISSING);
  assert.ok(Array.isArray(onDisk));
  assert.equal(onDisk.length, 3);

  // 模拟重启进程后重新读盘
  const reloaded = await listVoiceTemplates(dir);
  assert.deepEqual(reloaded.map(item => item.name), ['默认模板', '子宫肌瘤', '红房子']);
});

test('多套模板互不覆盖，保存修改只动自己并递增版本', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  const a = await saveVoiceTemplate(dir, input('子宫肌瘤'));
  const b = await saveVoiceTemplate(dir, { ...input('红房子'), id: undefined });
  await saveVoiceTemplate(dir, { ...a, promptTemplate: '子宫肌瘤 v2 {finalReport}' });

  const list = await listVoiceTemplates(dir);
  assert.equal(list.length, 3);
  assert.equal(list[0].promptTemplate, '旧规则 {finalReport}');
  assert.equal(list.find(item => item.id === a.id).promptTemplate, '子宫肌瘤 v2 {finalReport}');
  assert.equal(list.find(item => item.id === a.id).version, 2);
  assert.equal(list.find(item => item.id === b.id).promptTemplate, '红房子 规则 {finalReport}');
  assert.equal(list.find(item => item.id === b.id).version, 1);
});

test('模板拒绝空名称、超长名称、重名、缺占位符与过期覆盖', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  for (const name of ['', '   ', 'a'.repeat(101)]) {
    await assert.rejects(saveVoiceTemplate(dir, input(name)), /模板名称/);
  }
  await assert.rejects(
    saveVoiceTemplate(dir, { name: '缺占位符', promptTemplate: '没有占位符' }),
    /finalReport/
  );
  const a = await saveVoiceTemplate(dir, input('子宫肌瘤'));
  await assert.rejects(saveVoiceTemplate(dir, input(' 子宫肌瘤 ')), /名称已存在/);
  await saveVoiceTemplate(dir, a);                                  // 保存成功，版本 1 → 2
  await assert.rejects(saveVoiceTemplate(dir, a), /已在其他页面修改/); // 用旧版本号再存
  await assert.rejects(
    saveVoiceTemplate(dir, { id: 'voice-tpl-不存在', name: 'x', promptTemplate: '{finalReport}' }),
    /不存在/
  );
});

test('提示词留空表示恢复系统内置默认', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  const a = await saveVoiceTemplate(dir, input('子宫肌瘤'));
  const restored = await saveVoiceTemplate(dir, { ...a, promptTemplate: '' });
  assert.equal(restored.promptTemplate, DEFAULT_VOICE_RULE_PROMPT);
});

test('默认模板不可删除，其余可删除且至少保留一套', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  await assert.rejects(deleteVoiceTemplate(dir, 'default'), /默认模板不可删除/);

  const a = await saveVoiceTemplate(dir, input('子宫肌瘤'));
  assert.equal(await deleteVoiceTemplate(dir, a.id), true);
  assert.equal((await listVoiceTemplates(dir)).length, 1);

  await assert.rejects(deleteVoiceTemplate(dir, 'voice-tpl-不存在'), /不存在/);
});

test('并发新建同名模板只成功一次，两套不同名都能存下', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  await Promise.all([input('A'), input('B')].map(item => saveVoiceTemplate(dir, item)));
  assert.equal((await listVoiceTemplates(dir)).length, 3);

  const results = await Promise.allSettled([1, 2].map(() => saveVoiceTemplate(dir, input('重复'))));
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal((await listVoiceTemplates(dir)).length, 4);
});

test('旧的单套接口写的是默认模板', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  const saved = await saveVoiceRules(dir, { promptTemplate: '新规则 {finalReport}' });
  assert.equal(saved.id, 'default');
  assert.equal((await loadVoiceRules(dir)).promptTemplate, '新规则 {finalReport}');
  assert.equal((await listVoiceTemplates(dir))[0].promptTemplate, '新规则 {finalReport}');
});

test('口述批次记录模板名与实际使用的提示词快照', async t => {
  const dir = await fixture(t, '旧规则 {finalReport}');
  const batch = await saveVoiceBatch(dir, {
    name: '口述批次',
    reportBatchId: 'r1',
    modelId: 'm1',
    templateId: 'voice-tpl-1',
    templateName: '子宫肌瘤',
    promptTemplate: '当时的提示词 {finalReport}',
    cases: [{ id: 'c1', sourceRow: 2, finalReport: 'a', voiceText: '口述一', status: '成功' }]
  });
  assert.equal(batch.templateName, '子宫肌瘤');
  assert.equal(batch.promptTemplate, '当时的提示词 {finalReport}');

  const summary = voiceBatchSummary(batch);
  assert.equal(summary.templateId, 'voice-tpl-1');
  assert.equal(summary.templateName, '子宫肌瘤');
});
