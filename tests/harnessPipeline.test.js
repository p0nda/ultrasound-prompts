import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStage1Output, renderPromptTemplate, runPipeline, runSingleCase } from '../src/harness/pipeline.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function validV2Payload(overrides = {}) {
  return {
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
    conclusions: [],
    ...overrides
  };
}

test('renderPromptTemplate 只替换声明变量，保留文档占位符 {exam_route}/{length}', async () => {
  const genMd = await readFile(path.join(REPO_ROOT, 'v2/generation_v2.md'), 'utf8');
  const rendered = renderPromptTemplate(genMd, {
    templateInfo: '模板内容',
    structuredData: '{"schema_version":"2.0.0"}'
  });
  assert.ok(rendered.includes('模板内容'));
  assert.ok(rendered.includes('{"schema_version":"2.0.0"}'));
  assert.ok(rendered.includes('{exam_route}'));
  assert.ok(rendered.includes('{length}'));
});

test('parseStage1Output 兼容 structured_json、代码块围栏与 open_text', () => {
  const s = parseStage1Output(JSON.stringify(validV2Payload()), 'structured_json');
  assert.equal(s.mode, 'structured_json');
  assert.equal(s.parseOk, true);
  assert.equal(s.strictJson, true);

  const fenced = parseStage1Output('```json\n{"processed_text":"子宫前位"}\n```', 'auto');
  assert.equal(fenced.mode, 'open_text');
  assert.equal(fenced.strictJson, false);
  assert.equal(fenced.processedText, '子宫前位');
});

test('v2-strict-retry 在 Stage 1 缺必填字段时触发 1 次自修复并应用可审计后置防呆', async () => {
  const schema = JSON.parse(await readFile(path.join(REPO_ROOT, 'v2/schema_v2.json'), 'utf8'));
  let cleanCalls = 0;
  const mockCaller = async (_model, prompt, options) => {
    if (options.sceneCode === 'SPEECH_TO_TEXT') {
      cleanCalls += 1;
      if (cleanCalls === 1) {
        const broken = validV2Payload();
        delete broken.conclusions;
        return { ok: true, outputText: JSON.stringify(broken), durationMs: 10 };
      }
      assert.ok(prompt.includes('Schema 自修复指令'));
      return { ok: true, outputText: JSON.stringify(validV2Payload()), durationMs: 12 };
    }
    return {
      ok: true,
      outputText: JSON.stringify({
        findings: '【子宫】【经阴道】\n子宫位置：前位；子宫大小：长径50mm，左右径45mm，前后径40mm；\n内膜厚度8mm，宫内IUD: 无。宫颈长度:mm\n【盆腔积液】：无。\n超声提示：目前子宫及双卵巢未见明显异常占位。',
        conclusion: '目前子宫及双卵巢未见明显异常占位。',
        thinkOut: 'ok'
      }),
      durationMs: 15
    };
  };

  const res = await runSingleCase(
    { idx: 1, rowNumber: 1, voiceText: '前位子宫50乘45乘40，内膜8，宫颈30' },
    {
      cleanPrompt: '清洗：{voiceInfo}',
      genPrompt: '模板：{templateInfo}\n数据：{structuredData}',
      schema,
      harness: 'v2-strict-retry',
      model1: { id: 'm1', name: 'm1', maxTokens: 4000 },
      model2: { id: 'm2', name: 'm2', maxTokens: 4000 },
      template: { id: 't1', name: '常规', content: 'tpl' },
      modelCaller: mockCaller
    }
  );

  assert.equal(cleanCalls, 2);
  assert.equal(res.harnessTrace.retryCount, 1);
  assert.equal(res.harnessTrace.retryImproved, true);
  assert.equal(res.s1SchemaValid, true);
  assert.ok(!res.scenario2Findings.includes('宫颈长度:mm'));
  assert.ok(!res.scenario2Findings.includes('超声提示：'));
  assert.ok(res.harnessTrace.transforms.length >= 1);
});

test('runSingleCase 支持自定义 .mjs Harness 插件、模板自动路由和门禁统一 CPT_TRACE_ID', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'us-harness-custom-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const customPath = path.join(tmp, 'myHarness.mjs');
  await writeFile(customPath, `
    import v2Structured from '${path.join(REPO_ROOT, 'src/harness/v2Structured.js')}';
    export default {
      ...v2Structured,
      id: 'custom-test',
      name: 'Custom Test Harness',
      async beforeClean({ voiceText, harnessTrace }) {
        harnessTrace.notes.push('custom-before-clean');
        return { voiceText: voiceText.trim() };
      }
    };
  `, 'utf8');

  const schema = JSON.parse(await readFile(path.join(REPO_ROOT, 'v2/schema_v2.json'), 'utf8'));
  const seenGateTraces = [];
  const res = await runSingleCase(
    { idx: 1, rowNumber: 1, voiceText: '  双子宫，左子宫前位，右子宫后位  ' },
    {
      cleanPrompt: '清洗：{voiceInfo}',
      genPrompt: '模板：{templateInfo}\n数据：{structuredData}',
      schema,
      harness: customPath,
      templateAutoSelect: true,
      templateMap: {
        normal: { id: 'normal', name: '常规不含卵泡', content: '常规模板' },
        double: { id: 'double', name: '双子宫_2026-09-20', content: '双子宫模板' }
      },
      gateSettings: { enabled: true, baseUrl: 'http://127.0.0.1:15445', systemSourceNo: 'UIS' },
      model1: { id: 'cp', name: 'cp', adapter: 'copilot', hospitalSOID: '993995', maxTokens: 4000 },
      model2: { id: 'cp', name: 'cp', adapter: 'copilot', hospitalSOID: '993995', maxTokens: 4000 },
      template: { id: 'normal', name: '常规不含卵泡', content: '常规模板' },
      modelCaller: async (_m, prompt, opts) => {
        seenGateTraces.push(opts.gateContext?.traceId);
        if (opts.sceneCode === 'SPEECH_TO_TEXT') {
          const payload = validV2Payload();
          payload.uterus.is_double_uterus = true;
          return { ok: true, outputText: JSON.stringify(payload), durationMs: 5, gate: { stage: 'SPEECH_CAPTURE' } };
        }
        assert.ok(prompt.includes('双子宫模板'));
        return {
          ok: true,
          outputText: JSON.stringify({ findings: '双子宫所见 50*45*40mm 内膜8mm 宫颈30mm', conclusion: '双子宫。', thinkOut: 'ok' }),
          durationMs: 6,
          httpStatus: 200,
          gate: { stage: 'REPORT_CHECK', available: true, verdict: 'PASS', score: 100 },
          reportCompare: {
            changed: false,
            draft: { findings: '双子宫所见 50*45*40mm 内膜8mm 宫颈30mm', conclusion: '双子宫。' },
            final: { findings: '双子宫所见 50*45*40mm 内膜8mm 宫颈30mm', conclusion: '双子宫。' }
          }
        };
      }
    }
  );

  assert.equal(res.harnessId, 'custom-test');
  assert.ok(res.harnessTrace.notes.includes('custom-before-clean'));
  assert.equal(res.templateName, '双子宫_2026-09-20');
  assert.equal(seenGateTraces.length, 2);
  assert.equal(seenGateTraces[0], seenGateTraces[1]);
  assert.ok(seenGateTraces[0].startsWith('gate-'));
  assert.equal(res.gateEvaluation.status, '可用');
});

test('runPipeline 支持多轮稳定性统计与断点续跑', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'us-pipeline-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const outFile = path.join(tmp, 'result.json');

  let calls = 0;
  const runMulti = await runPipeline({
    cases: [{ idx: 1, rowNumber: 1, voiceText: '子宫大小50乘45乘40' }],
    cleanPrompt: '{voiceInfo}',
    genPrompt: '{structuredData}',
    harness: 'passthrough',
    rounds: 2,
    concurrency: 1,
    model1: { id: 'm1', name: 'm1', maxTokens: 2000 },
    modelCaller: async (_m, _p, opts) => {
      calls += 1;
      if (opts.sceneCode === 'SPEECH_TO_TEXT') {
        return { ok: true, outputText: JSON.stringify({ processed_text: '子宫50*45*40mm' }), durationMs: 5 };
      }
      // 第 1 轮输出合法报告，第 2 轮故意制造空槽触发抖动检测
      const findings = calls <= 2 ? '子宫大小：长径50mm，左右径45mm，前后径40mm' : '子宫大小：长径mm';
      return { ok: true, outputText: JSON.stringify({ findings, conclusion: '目前子宫及双卵巢未见明显异常占位。', thinkOut: 'ok' }), durationMs: 5 };
    }
  });
  assert.equal(runMulti.stability.jitter, 1);
  assert.equal(runMulti.results.length, 2);

  // 断点续跑测试
  let resumeCalls = 0;
  await writeFile(outFile, JSON.stringify({
    results: [{ idx: 1, rowNumber: 1, round: 1, scenario1Status: '成功', scenario2Status: '成功', clinicalAudit: { passed: true, issues: [] } }]
  }));
  const resumed = await runPipeline({
    cases: [
      { idx: 1, rowNumber: 1, voiceText: 'case1' },
      { idx: 2, rowNumber: 2, voiceText: 'case2' }
    ],
    cleanPrompt: '{voiceInfo}',
    genPrompt: '{voiceInfo}',
    harness: 'passthrough',
    outFile,
    resume: true,
    model1: { id: 'm1', name: 'm1', maxTokens: 2000 },
    modelCaller: async (_m, _p, opts) => {
      resumeCalls += 1;
      if (opts.sceneCode === 'SPEECH_TO_TEXT') return { ok: true, outputText: '{"processed_text":"ok"}', durationMs: 2 };
      return { ok: true, outputText: '{"findings":"ok","conclusion":"目前子宫及双卵巢未见明显异常占位。","thinkOut":"ok"}', durationMs: 2 };
    }
  });
  assert.equal(resumeCalls, 2);
  assert.equal(resumed.results.length, 2);
});
