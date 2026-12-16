import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateManifestChecksums, validateRepository } from '../src/validation/manifestCheck.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('真实仓库 validateRepository 全部通过 (manifest + schema + v2/clean + v2/generation)', async () => {
  const res = await validateRepository(REPO_ROOT);
  assert.equal(res.ok, true, `预期校验全过，实际错误: ${res.errors.join('; ')}`);
  assert.equal(res.activeVersion, '2.0.0');
  assert.equal(res.checksumChecks.length, 3);
  assert.ok(res.checksumChecks.every(c => c.ok));
  assert.ok(res.cleanExamples.length >= 4);
  assert.ok(res.cleanExamples.every(e => e.ok));
  assert.ok(res.generationExamples.length >= 1);
  assert.ok(res.generationExamples.every(e => e.ok));
});

test('validateRepository 能检出校验和漂移并可用 updateManifestChecksums 修复', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'us-manifest-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));

  await cp(path.join(REPO_ROOT, 'manifest.json'), path.join(tmp, 'manifest.json'));
  await cp(path.join(REPO_ROOT, 'v2'), path.join(tmp, 'v2'), { recursive: true });

  const genPath = path.join(tmp, 'v2/generation_v2.md');
  const origGen = await readFile(genPath, 'utf8');
  await writeFile(genPath, `${origGen}\n<!-- minor comment -->\n`, 'utf8');

  const failed = await validateRepository(tmp);
  assert.equal(failed.ok, false);
  assert.ok(failed.errors.some(e => e.includes('校验和不一致')));

  await updateManifestChecksums(tmp, '2.0.0');
  const passed = await validateRepository(tmp);
  assert.equal(passed.ok, true);
});
