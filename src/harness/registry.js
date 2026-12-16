import { access } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import passthrough from './passthrough.js';
import v2Structured from './v2Structured.js';
import v2StrictRetry from './v2StrictRetry.js';

const BUILTINS = [passthrough, v2Structured, v2StrictRetry];

export function listHarnesses() {
  return BUILTINS.map(h => ({
    id: h.id,
    name: h.name,
    description: h.description,
    capabilities: h.capabilities || []
  }));
}

export async function resolveHarness(idOrPath = 'v2-structured', repoRoot = process.cwd()) {
  const key = String(idOrPath || 'v2-structured').trim();
  const builtin = BUILTINS.find(h => h.id === key);
  if (builtin) return builtin;

  const candidate = path.isAbsolute(key) ? key : path.resolve(repoRoot, key);
  try {
    await access(candidate);
  } catch {
    throw new Error(`未知 Harness「${key}」；可选内置 Harness: ${BUILTINS.map(h => h.id).join(', ')}，或提供合法的自定义 .mjs/.js 模块路径`);
  }
  const mod = await import(pathToFileURL(candidate).href);
  const harness = mod?.default || mod;
  if (!harness || typeof harness !== 'object' || !harness.id) {
    throw new Error(`自定义 Harness 模块 ${candidate} 必须默认导出包含 id 的对象`);
  }
  return harness;
}
