import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('/api/platform/* 接口与模型密钥脱敏集成测试', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'us-platform-api-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const mockCaller = async (_model, _prompt, opts) => {
    if (opts.sceneCode === 'SPEECH_TO_TEXT') {
      return {
        ok: true,
        durationMs: 11,
        outputText: JSON.stringify({
          schema_version: '2.0.0',
          exam_route: null,
          uterus: { is_double_uterus: false, position: '前位', size_mm: { length: 50, width: 45, ap: 40 }, morphology: null, echogenicity: null, echogenicity_note: null, myometrial_blood_flow: null, status_note: null, double_uterus: null },
          endometrium: { mode: 'thickness', thickness_mm: 8, single_layer_mm: null, cavity_separation_mm: null, two_groups_mm: null, echogenicity: null, notes: [] },
          iud: { status: null, position_note: null },
          cervix: { length_mm: 30, notes: [], cancer_staging: null },
          cesarean_scar: null,
          uterine_lesions: [],
          adnexa: { right: { ovary: null, adnexal_lesions: [] }, left: { ovary: null, adnexal_lesions: [] } },
          other_pelvic_findings: [],
          pelvic_fluid: { status: null, posterior_mm: null, anterior_mm: null },
          arterial_doppler: [],
          conclusions: []
        })
      };
    }
    return {
      ok: true,
      durationMs: 14,
      outputText: JSON.stringify({
        findings: '【子宫】【经阴道】\n子宫位置：前位；子宫大小：长径50mm，左右径45mm，前后径40mm；\n内膜厚度8mm，宫内IUD: 无。宫颈长度:30mm\n【盆腔积液】：无。',
        conclusion: '目前子宫及双卵巢未见明显异常占位。',
        thinkOut: '测试渲染'
      })
    };
  };

  const server = createServer({ dataDir, repoRoot: REPO_ROOT, modelCaller: mockCaller });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  // 1. /api/health & /api/platform/manifest & /api/platform/validate & /api/platform/harnesses
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);

  const manifestRes = await (await fetch(`${base}/api/platform/manifest`)).json();
  assert.equal(manifestRes.activeVersion, '2.0.0');

  const valRes = await (await fetch(`${base}/api/platform/validate`, { method: 'POST' })).json();
  assert.equal(valRes.ok, true);

  const harnessesRes = await (await fetch(`${base}/api/platform/harnesses`)).json();
  assert.ok(harnessesRes.harnesses.some(h => h.id === 'v2-structured'));

  // 2. /api/models 密钥及 customHeaders 脱敏
  const savedModel = await (await fetch(`${base}/api/models`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '测试网关模型',
      adapter: 'openai',
      baseUrl: 'https://example.invalid/v1',
      model: 'qwen-test',
      apiKey: 'sk-secret-abcdef1234',
      customHeaders: 'Authorization: Bearer secret-token-9999\nX-Normal: ok'
    })
  })).json();
  assert.ok(!savedModel.model.apiKey.includes('abcdef1234'));
  assert.ok(!savedModel.model.customHeaders.includes('9999'));
  assert.ok(savedModel.model.customHeaders.includes('X-Normal: ok'));

  // 3. /api/platform/sync-manifest-scheme
  const syncRes = await (await fetch(`${base}/api/platform/sync-manifest-scheme`, { method: 'POST', body: '{}' })).json();
  assert.equal(syncRes.scheme.harnessId, 'v2-structured');
  assert.ok(syncRes.scheme.scenario2.promptTemplate.includes('{structuredData}'));

  // 4. /api/platform/quick-run
  const qr = await (await fetch(`${base}/api/platform/quick-run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      voiceText: '前位子宫50乘45乘40，内膜8，宫颈30',
      modelId: savedModel.model.id,
      harnessId: 'v2-structured'
    })
  })).json();
  assert.equal(qr.ok, true);
  assert.equal(qr.result.s1SchemaValid, true);
  assert.equal(qr.audit.passed, true);
  assert.ok(qr.reportText.includes('长径50mm'));
});
