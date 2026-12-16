import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditCase,
  extractMeasurementNumbers,
  summarizeAudits
} from '../src/validation/clinicalAssertions.js';

test('extractMeasurementNumbers 保留临床测值并过滤时间/次数噪声', () => {
  const nums = extractMeasurementNumbers('内膜五七次，16号来的，今年35岁，宫颈36，子宫大小四八四四四零，后陷凹18mm，评分1分');
  assert.ok(nums.includes(5));
  assert.ok(nums.includes(36));
  assert.ok(nums.includes(48));
  assert.ok(nums.includes(44));
  assert.ok(nums.includes(40));
  assert.ok(nums.includes(18));
  assert.ok(nums.includes(1));
  assert.ok(!nums.includes(7));
  assert.ok(!nums.includes(16));
  assert.ok(!nums.includes(35));
});

test('auditCase 检测空槽、0mm、占位符泄漏、结论互斥、未探及入结论、内膜回声丢失与数值丢失', () => {
  const bad = auditCase({
    originalVoice: '子宫大小56乘52乘49，内膜13回声欠均，左卵巢一直看不到。提示子宫小肌瘤可能。',
    stage1Ok: true,
    stage1Raw: '{}',
    stage1Parsed: {
      mode: 'structured_json',
      parseOk: true,
      strictJson: true,
      structuredData: {
        schema_version: '2.0.0',
        uterus: { size_mm: { length: 56, width: 52, ap: 0 } },
        endometrium: { mode: 'thickness', thickness_mm: 13, echogenicity: '内膜回声欠均', notes: [] },
        iud: { status: null },
        cervix: { length_mm: null, notes: [] },
        adnexa: { right: { ovary: null, adnexal_lesions: [] }, left: { ovary: { status: 'not_detected' }, adnexal_lesions: [] } },
        pelvic_fluid: { status: null },
        conclusions: [{ text: '子宫小肌瘤可能', orads: null }]
      }
    },
    schemaValidation: { valid: true, errors: [] },
    stage2Ok: true,
    stage2Parsed: { findings: 'dummy', conclusion: 'dummy' },
    findings: '超声所见：\n子宫大小：长径56mm，左右径52mm，前后径mm；宫颈长度:mm\n内膜厚度13mm，{exam_route}',
    conclusion: '超声提示：\n左卵巢未探及。\n目前子宫及双卵巢未见明显异常占位。\n子宫小肌瘤可能。'
  });

  assert.equal(bad.passed, false);
  const codes = new Set(bad.issues.map(i => i.code));
  assert.ok(codes.has('S1_ZERO_MEASUREMENT'));
  assert.ok(codes.has('S2_EMPTY_SLOT'));
  assert.ok(codes.has('S2_PLACEHOLDER_LEAK'));
  assert.ok(codes.has('S2_HEADING_LEAK'));
  assert.ok(codes.has('S2_CONCLUSION_MUTUAL_EXCLUSION'));
  assert.ok(codes.has('S2_NOT_DETECTED_IN_CONCLUSION'));
  assert.ok(codes.has('S2_MISSING_ENDOMETRIUM_ECHO'));
});

test('Case 14 类合规报告通过全部临床断言并正确汇总', () => {
  const good = auditCase({
    originalVoice: '子宫后位56乘52乘49，内膜13。回声欠均。宫颈33，后壁肌层中低回声直径8mm，右卵巢28乘21乘15，左侧无回声30乘27乘24。提示子宫小肌瘤可能，内膜欠均。',
    stage1Ok: true,
    stage1Raw: '{}',
    stage1Parsed: {
      mode: 'structured_json',
      parseOk: true,
      strictJson: true,
      structuredData: {
        schema_version: '2.0.0',
        uterus: { position: '后位', size_mm: { length: 56, width: 52, ap: 49 } },
        endometrium: { mode: 'thickness', thickness_mm: 13, echogenicity: '内膜回声欠均', notes: [] },
        iud: { status: null },
        cervix: { length_mm: 33, notes: [] },
        uterine_lesions: [{ category: 'myometrium', location: '子宫后壁肌层', echo: '中低回声区', diameter_mm: 8 }],
        adnexa: {
          right: { ovary: { status: 'measured', size_mm: [28, 21, 15] }, adnexal_lesions: [] },
          left: { ovary: null, adnexal_lesions: [{ location_prefix: '左侧', echo: '无回声', size_mm: [30, 27, 24] }] }
        },
        pelvic_fluid: { status: null },
        conclusions: [{ text: '子宫小肌瘤可能', orads: null }, { text: '内膜欠均', orads: null }]
      }
    },
    schemaValidation: { valid: true, errors: [] },
    stage2Ok: true,
    stage2Parsed: { findings: 'ok', conclusion: 'ok' },
    findings: '【子宫】【经阴道】\n子宫位置：后位；子宫大小：长径56mm，左右径52mm，前后径49mm；\n内膜厚度13mm，内膜回声欠均，宫内IUD: 无。宫颈长度:33mm\n子宫后壁肌层中低回声区：直径8mm。\n【附件】\n右卵巢：大小28*21*15mm\n左侧无回声：大小30*27*24mm\n【盆腔积液】：无。',
    conclusion: '子宫小肌瘤可能。\n内膜欠均。'
  });

  assert.equal(good.passed, true, `预期通过，实际问题: ${JSON.stringify(good.issues)}`);
  const summary = summarizeAudits([good]);
  assert.equal(summary.passed, 1);
  assert.equal(summary.passRate, 100);
  assert.equal(summary.endoPreservedRate, 100);
  assert.equal(summary.concFaithfulRate, 100);
});
