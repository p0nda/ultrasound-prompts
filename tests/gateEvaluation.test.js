import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGateResult, summarizeGateResults, normalizeGateSettings, renameDegradedGateStatus } from '../src/lab/gateEvaluation.js';

const sample = { scenario1Status: '成功', scenario2Status: '成功', scenario2Output: '{"findings":"测试所见"}', issues: [] };
const validGate = { stage: 'REPORT_CHECK', available: true, verdict: 'PASS', passed: true };
test('缺失、未知、不可用及错阶段门禁不参与有效对照', () => {
  for (const gate of [null, [], { ...validGate, available: false, reason: 'clean_speech_not_captured' },
    { ...validGate, verdict: 'UNKNOWN' }, { ...validGate, stage: 'SPEECH_CAPTURE' }]) {
    const result = evaluateGateResult({ ...sample, reportGate: gate }, {});
    assert.equal(result.status, '门禁不可用');
    assert.equal(result.comparison, '不参与对照');
    const summary = summarizeGateResults([{ gateEvaluation: result }]);
    assert.equal(summary.available, 0);
    assert.equal(summary.agreementRate, null);
  }
});
test('报告非法或生成失败，即使门禁 PASS 也不能显示为通过', () => {
  for (const [extra, status] of [
    [{ scenario2Output: '不是报告JSON' }, '报告格式无效'],
    [{ scenario2Status: '失败', scenario2Error: '超时' }, '报告调用失败'],
    [{ scenario1Status: '失败', scenario1Error: '无语音' }, '语音调用失败']
  ]) {
    const result = evaluateGateResult({ ...sample, reportGate: validGate, ...extra }, {});
    assert.equal(result.status, status);
    assert.equal(result.comparison, '不参与对照');
  }
});
test('规则对照区分疑似漏检和额外提示，不当作已确认误报', () => {
  const results = [
    { ...sample, reportGate: validGate },
    { ...sample, reportGate: { ...validGate, verdict: 'FAIL', passed: false } },
    { ...sample, reportGate: validGate, issues: [{ scope: '场景二', type: '信息遗漏' }] },
    { ...sample, reportGate: { ...validGate, verdict: 'WARN' }, issues: [{ scope: '场景二', type: '信息遗漏' }] }
  ].map(r => ({ gateEvaluation: evaluateGateResult(r, {}) }));
  const summary = summarizeGateResults(results);
  assert.equal(summary.suspectedMisses, 1);
  assert.equal(summary.extraAlerts, 1);
  assert.equal(summary.agreementRate, 50);
});
test('无效地址、非 Copilot 和关联机构不一致不能启动对照', () => {
  const a = { adapter: 'copilot', baseUrl: 'http://direct', hospitalSOID: 'a' };
  assert.throws(() => normalizeGateSettings({ enabled: true, baseUrl: 'file:///etc' }), /HTTP/);
  assert.throws(() => normalizeGateSettings({ enabled: true, baseUrl: 'http://gate' }, [{ ...a, adapter: 'openai' }]), /Copilot/);
  assert.throws(() => normalizeGateSettings({ enabled: true, baseUrl: 'http://gate' }, [a, { ...a, hospitalSOID: 'b' }]), /相同/);
  assert.throws(() => normalizeGateSettings({ enabled: true, baseUrl: 'http://direct' }, [a]), /不能/);
});

test('所见和结论的非文本字段不能被强转后计入有效对照', () => {
  for (const report of [{ findings: {} }, { findings: [] }, { findings: 123 },
    { findings: '有效旧字段', findingsText: {} }, { findings: '所见', conclusion: {} },
    { findingsText: '所见', conclusionText: ['结论'] }]) {
    const result = evaluateGateResult({ ...sample, scenario2Output: JSON.stringify(report), reportGate: validGate }, {});
    assert.equal(result.status, '报告格式无效');
    assert.equal(summarizeGateResults([{ gateEvaluation: result }]).available, 0);
  }
});

test('新协议不要求 available，缺失原报告和质控降级不能成为有效改善配对', () => {  const current = { stage: 'REPORT_CHECK', verdict: 'FAIL', rewriteApplied: true };
  const valid = evaluateGateResult({ ...sample, reportGate: current, beforeReportText: sample.scenario2Output }, {});
  assert.equal(valid.pairAvailable, true);
  assert.equal(evaluateGateResult({ ...sample, reportGate: current }, {}).pairAvailable, false);
  assert.equal(evaluateGateResult({ ...sample, reportGate: { ...current, judge: { errorCode: 'unavailable' } },
    beforeReportText: sample.scenario2Output }, {}).pairAvailable, false);
});

test('门禁前后报告直接采用reportCompare两端，保留data.text仅作校验', () => {
  const reportCompare = { changed: true, draft: { findings: '原稿', conclusion: '' }, final: { findings: '质控稿', conclusion: '意见' } };
  const result = evaluateGateResult({ ...sample, reportGate: validGate, reportCompare,
    beforeReportText: '旧缓存原稿', scenario2Output: JSON.stringify({ findingsText: '质控稿', conclusionText: '意见' }) }, {});
  assert.deepEqual(JSON.parse(result.beforeReportText), reportCompare.draft);
  assert.deepEqual(JSON.parse(result.reportText), reportCompare.final);
  assert.equal(result.pairAvailable, true);
});

test('只有模型评委失败时标为「门禁判定降级」，报告对仍可用于独立评价', () => {
  const gate = { stage: 'REPORT_CHECK', available: true, verdict: 'FAIL', passed: false, score: 35,
    judge: { enabled: true, attempted: true, available: false, errorCode: 'judge_result_unrecognized' } };
  const result = evaluateGateResult({ ...sample, reportGate: gate, beforeReportText: sample.scenario2Output }, {});
  // 不能再笼统写成「服务未完成门禁判定」：门禁可用、规则判定也给了
  assert.equal(result.status, '门禁判定降级');
  assert.match(result.reason, /judge_result_unrecognized/);
  assert.match(result.reason, /规则判定 FAIL（35 分）/);
  // 门禁自身的对照不算有效配对（统计口径不变），但前后报告可用于我们自己的效果分析
  assert.equal(result.pairAvailable, false);
  assert.equal(result.reportsUsable, true);
  const summary = summarizeGateResults([{ gateEvaluation: result }]);
  assert.equal(summary.degraded, 1);
  assert.equal(summary.available, 0);
  assert.equal(summary.unavailable, 0);
  // 真·门禁不可用（available=false）仍走老文案，不能被降级分支吞掉
  const down = evaluateGateResult({ ...sample, reportGate: { ...gate, available: false, reason: '' },
    beforeReportText: sample.scenario2Output }, {});
  assert.equal(down.status, '门禁不可用');
  assert.equal(down.reason, '服务未完成门禁判定');
  assert.equal(down.reportsUsable, true);
});

test('旧记录里被误标为「门禁不可用」的降级行可改判，真不可用的不动', () => {
  const legacy = { status: '门禁不可用', reason: '服务未完成门禁判定',
    gate: { available: true, verdict: 'FAIL', score: 35, judge: { errorCode: 'judge_result_unrecognized' } } };
  assert.equal(renameDegradedGateStatus(legacy), true);
  assert.equal(legacy.status, '门禁判定降级');
  assert.match(legacy.reason, /judge_result_unrecognized/);
  assert.match(legacy.reason, /规则判定 FAIL（35 分）/);
  // 已经是对的、或真的不可用、或缺 judge 信息的，都不动
  for (const untouched of [
    { status: '可用', gate: { available: true, verdict: 'FAIL', judge: { errorCode: 'x' } } },
    { status: '门禁不可用', gate: { available: false, verdict: 'FAIL', judge: { errorCode: 'x' } } },
    { status: '门禁不可用', gate: { available: true, verdict: 'UNKNOWN', judge: { errorCode: 'x' } } },
    { status: '门禁不可用', gate: { available: true, verdict: 'FAIL' } },
    { status: '门禁不可用' }
  ]) {
    const before = untouched.status;
    const beforeReason = untouched.reason;
    assert.equal(renameDegradedGateStatus(untouched), false);
    assert.equal(untouched.status, before);
    assert.equal(untouched.reason, beforeReason);
  }
});
