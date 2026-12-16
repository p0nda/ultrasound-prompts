import path from 'node:path';
import { MISSING, readJsonFile, writeJsonFile } from '../jsonFile.js';
import { loadScenarios, newId } from './labStore.js';

const writes = new Map();
const schemesFile = dataDir => path.join(dataDir, 'lab', 'prompt-schemes.json');

function normalizeScheme(scheme) {
  if (!scheme || typeof scheme !== 'object') return scheme;
  const s1 = scheme.scenario1 && typeof scheme.scenario1 === 'object' ? scheme.scenario1 : {};
  const s2 = scheme.scenario2 && typeof scheme.scenario2 === 'object' ? scheme.scenario2 : {};
  return {
    ...scheme,
    harnessId: String(scheme.harnessId || ''),
    schemaPath: String(scheme.schemaPath || ''),
    scenario1: { ...s1, templateId: String(s1.templateId || s2.templateId || '') },
    scenario2: { ...s2, templateId: String(s2.templateId || '') }
  };
}

export async function listPromptSchemes(dataDir) {
  const value = await readJsonFile(schemesFile(dataDir), MISSING);
  if (value === MISSING) {
    return [normalizeScheme({ id: 'default', name: '默认方案', version: 1, ...await loadScenarios(dataDir) })];
  }
  if (!Array.isArray(value)) throw new Error('提示词方案文件格式无效');
  return value.map(normalizeScheme);
}

export function savePromptScheme(dataDir, input) {
  const file = schemesFile(dataDir);
  const task = (writes.get(file) || Promise.resolve()).then(async () => {
    const list = await listPromptSchemes(dataDir);
    const name = String(input?.name || '').trim();
    if (!name || name.length > 100) throw new Error('方案名称须为 1–100 个字符');
    const current = input?.id ? list.find(item => item.id === input.id) : null;
    if (input?.id && !current) throw new Error('提示词方案不存在，请刷新后重试');
    if (current && Number(input.version) !== current.version) throw new Error('方案已在其他页面修改，请刷新后再保存');
    if (list.some(item => item.id !== current?.id && item.name === name)) throw new Error('方案名称已存在，请使用其他名称');
    const p1 = String(input?.scenario1?.promptTemplate || '');
    const p2 = String(input?.scenario2?.promptTemplate || '');
    if (!p1.includes('{voiceInfo}')) throw new Error('语音修正提示词必须包含 {voiceInfo}');
    if (!p2.trim() || (!p2.includes('{voiceInfo}') && !p2.includes('{structuredData}') && !p2.includes('{processedText}'))) {
      throw new Error('生成报告提示词必须包含 {voiceInfo} 或 {structuredData} 占位符');
    }
    const updatedAt = new Date().toISOString();
    const record = {
      id: current?.id || newId('scheme'),
      name,
      version: (current?.version || 0) + 1,
      updatedAt,
      harnessId: String(input?.harnessId ?? current?.harnessId ?? ''),
      schemaPath: String(input?.schemaPath ?? current?.schemaPath ?? ''),
      scenario1: {
        name: '语音转文字修正',
        promptTemplate: p1,
        modelId: String(input.scenario1?.modelId || ''),
        templateId: String(input.scenario1?.templateId || ''),
        updatedAt
      },
      scenario2: {
        name: '生成报告',
        promptTemplate: p2,
        modelId: String(input.scenario2?.modelId || ''),
        templateId: String(input.scenario2?.templateId || ''),
        updatedAt
      }
    };
    const next = current ? list.map(item => item.id === current.id ? record : item) : [...list, record];
    await writeJsonFile(file, next);
    return record;
  });
  const settled = task.then(() => undefined, () => undefined);
  writes.set(file, settled);
  settled.then(() => { if (writes.get(file) === settled) writes.delete(file); });
  return task;
}
