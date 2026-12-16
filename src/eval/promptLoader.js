import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { listPromptSchemes } from '../lab/promptSchemes.js';

export async function loadManifest(repoRoot) {
  const raw = await readFile(path.join(repoRoot, 'manifest.json'), 'utf8');
  return JSON.parse(raw);
}

/**
 * 加载提示词与可选 Schema：
 * 优先级：显式文件 (--clean/--gen) > 保存的方案 (--scheme) > manifest 版本 (--version 或 active_version)。
 */
export async function loadPromptBundle({
  repoRoot = process.cwd(),
  dataDir = path.join(repoRoot, 'data'),
  version = '',
  cleanPath = '',
  genPath = '',
  schemaPath = '',
  schemeId = ''
} = {}) {
  const manifest = await loadManifest(repoRoot);
  const targetVersion = version || manifest.active_version;
  const verEntry = manifest.versions?.[targetVersion];

  let label = `v${targetVersion}`;
  let cleanPrompt = '';
  let genPrompt = '';
  let resolvedCleanPath = cleanPath ? path.resolve(repoRoot, cleanPath) : '';
  let resolvedGenPath = genPath ? path.resolve(repoRoot, genPath) : '';
  let resolvedSchemaPath = schemaPath ? path.resolve(repoRoot, schemaPath) : '';
  let defaultHarnessId = '';

  if (schemeId) {
    const schemes = await listPromptSchemes(dataDir);
    const hit = schemes.find(s => s.id === schemeId || s.name === schemeId);
    if (!hit) throw new Error(`未找到提示词方案「${schemeId}」`);
    label = `scheme:${hit.name}`;
    cleanPrompt = hit.scenario1?.promptTemplate || '';
    genPrompt = hit.scenario2?.promptTemplate || '';
    if (!resolvedSchemaPath && hit.schemaPath) {
      resolvedSchemaPath = path.resolve(repoRoot, hit.schemaPath);
    }
    defaultHarnessId = hit.harnessId || '';
  }

  if (verEntry?.artifacts) {
    if (!resolvedCleanPath && !cleanPrompt && verEntry.artifacts.clean?.path) {
      resolvedCleanPath = path.resolve(repoRoot, verEntry.artifacts.clean.path);
    }
    if (!resolvedGenPath && !genPrompt && verEntry.artifacts.generation?.path) {
      resolvedGenPath = path.resolve(repoRoot, verEntry.artifacts.generation.path);
    }
    if (!resolvedSchemaPath && verEntry.artifacts.schema?.path) {
      const shouldAttachSchema = !schemeId || genPrompt.includes('{structuredData}');
      if (shouldAttachSchema) {
        resolvedSchemaPath = path.resolve(repoRoot, verEntry.artifacts.schema.path);
      }
    }
  }

  if (resolvedCleanPath) {
    cleanPrompt = await readFile(resolvedCleanPath, 'utf8');
    if (cleanPath) label = path.basename(cleanPath);
  }
  if (resolvedGenPath) {
    genPrompt = await readFile(resolvedGenPath, 'utf8');
  }

  if (!cleanPrompt.trim()) throw new Error('未能加载 Stage 1 (clean) 提示词');
  if (!genPrompt.trim()) throw new Error('未能加载 Stage 2 (generation) 提示词');

  let schema = null;
  if (resolvedSchemaPath) {
    schema = JSON.parse(await readFile(resolvedSchemaPath, 'utf8'));
  }

  const mode = (schema || genPrompt.includes('{structuredData}')) ? 'structured_json' : 'open_text';
  if (!defaultHarnessId) {
    defaultHarnessId = mode === 'structured_json' ? 'v2-structured' : 'passthrough';
  }

  return {
    label,
    version: targetVersion,
    mode,
    cleanPrompt,
    genPrompt,
    schema,
    cleanPath: resolvedCleanPath,
    genPath: resolvedGenPath,
    schemaPath: resolvedSchemaPath,
    defaultHarnessId
  };
}
