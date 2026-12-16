import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGateCase } from '../src/lab/gateImprovement.js';
import { renderGatePanel } from '../public/gateView.js';
const item = () => ({ originalVoice: '厚8mm', gateEvaluation: { pairAvailable: true,
  beforeReportText: '{"findings":"正常"}', reportText: '{"findings":"厚8mm"}' } });

test('独立模型收到同一次请求前后报告，保存改进依据并在页面展示', async () => {
  const row = item();
  await analyzeGateCase(row, {}, {}, async (_, prompt) => {
    assert.match(prompt, /正常/); assert.match(prompt, /厚8mm/);
    return { ok: true, outputText: JSON.stringify({ reason: '补回厚度',
      changes: [{ before: '正常', after: '厚8mm', effect: '改进', assessment: '修复遗漏' }],
      remainingIssues: [], newIssues: [] }) };
  });
  assert.equal(row.gateEvaluation.improvement.verdict, '有改进');
  const html = renderGatePanel({ gateSettings: { enabled: true }, results: [row] });
  assert.match(html, /门禁前报告/); assert.match(html, /门禁后报告/); assert.match(html, /修复遗漏/);
});

test('缺少原报告不调用模型，超时和非法输出不算改善', async () => {
  // 真正的「缺少原报告」= 报告对拿不到，而不是只看 pairAvailable 标记
  const missing = item();
  missing.gateEvaluation.pairAvailable = false;
  delete missing.gateEvaluation.beforeReportText;
  delete missing.gateEvaluation.reportText;
  await analyzeGateCase(missing, {}, {}, async () => { throw new Error('不应调用'); });
  assert.equal(missing.gateEvaluation.improvement.status, 'unavailable');
  for (const caller of [async () => { throw new Error('超时'); }, async () => ({ ok: true, outputText: '{}' })]) {
    const row = item(); await analyzeGateCase(row, {}, {}, caller);
    assert.equal(row.gateEvaluation.improvement.status, 'failed');
    assert.equal(row.gateEvaluation.improvement.verdict, '无法判断');
  }
});

test('门禁判定降级（模型评委失败）不影响独立评价：报告对完整就照评', async () => {
  const row = item();
  row.gateEvaluation.pairAvailable = false;      // 门禁自身不算有效配对
  row.gateEvaluation.reportsUsable = true;       // 但前后报告都在
  row.gateEvaluation.status = '门禁判定降级';
  row.gateEvaluation.reason = '模型评委未返回可识别结果（judge_result_unrecognized）';
  await analyzeGateCase(row, {}, {}, async () => ({ ok: true, outputText: JSON.stringify({
    reason: '两份报告一致', changes: [], remainingIssues: [], newIssues: [] }) }));
  assert.equal(row.gateEvaluation.improvement.status, 'completed');
  assert.equal(row.gateEvaluation.improvement.verdict, '无法判断');
  const html = renderGatePanel({ gateSettings: { enabled: true }, results: [row] });
  assert.match(html, /门禁判定降级/);
  assert.match(html, /judge_result_unrecognized/);
});

test('门禁前后报告逐字一致时直接判「无明显变化」，不调用模型', async () => {
  const same = '{"findings":"子宫大小：长径61mm。","conclusion":"宫内早孕，另外子宫肌瘤可能。"}';
  const row = { originalVoice: '另外子宫机留可能', gateEvaluation: { reportsUsable: true,
    reportCompare: { changed: false, draft: JSON.parse(same), final: JSON.parse(same) },
    beforeReportText: same, reportText: same } };
  await analyzeGateCase(row, {}, {}, async () => { throw new Error('逐字一致时不该调用模型'); });
  const imp = row.gateEvaluation.improvement;
  assert.equal(imp.status, 'completed');
  assert.equal(imp.verdict, '无明显变化');
  assert.deepEqual(imp.changes, []);
  assert.equal(imp.source, 'text-diff');
  assert.match(imp.reason, /逐字一致/);
});

test('总评由逐条 effect 推导，模型自报的 verdict 不作数', async () => {
  const row = { originalVoice: '长径61，形态规则。', gateEvaluation: { reportsUsable: true,
    beforeReportText: '{"findings":"子宫大小：长径61mm。\\n形态：规则。","conclusion":"宫内早孕。"}',
    reportText: '{"findings":"子宫大小：长径61mm。\\n形态：不规则。","conclusion":"宫内早孕。"}' } };
  await analyzeGateCase(row, {}, {}, async () => ({ ok: true, outputText: JSON.stringify({
    verdict: '有改进',                                    // 模型自报，应被忽略
    reason: '整体说明',
    cosmetic: '数值与单位间增补空格，无实质影响',
    changes: [
      { before: '子宫大小：长径61mm。', after: '子宫大小：长径 61mm。', effect: '改进', assessment: '补空格' },
      { before: '形态：规则。', after: '形态：不规则。', effect: '变差', assessment: '把规则改成不规则' }
    ], remainingIssues: [], newIssues: [] }) }));
  const imp = row.gateEvaluation.improvement;
  assert.equal(imp.verdict, '变差');                        // 任一变差 → 整体变差
  assert.equal(imp.changes.length, 1);
  assert.match(imp.cosmetic, /不计入门禁改善/);
  const html = renderGatePanel({ gateSettings: { enabled: true }, results: [row] });
  assert.match(html, /仅格式 \/ 同义调整（不计入改动）/);
  assert.match(html, /<strong>变差<\/strong>｜/);
});

test('有有效改进依据才判有改进，实质差异未解释时无法判断', async () => {
  const run = async changes => {
    const row = { originalVoice: '', gateEvaluation: { reportsUsable: true,
      beforeReportText: '{"findings":"甲"}', reportText: '{"findings":"乙"}' } };
    await analyzeGateCase(row, {}, {}, async () => ({ ok: true, outputText: JSON.stringify({
      reason: '说明', cosmetic: '', changes, remainingIssues: [], newIssues: [] }) }));
    return row.gateEvaluation.improvement.verdict;
  };
  assert.equal(await run([{ before: '甲', after: '乙', effect: '改进', assessment: 'a' }]), '有改进');
  assert.equal(await run([]), '无法判断');
});

test('模型的「修改前」引用了口述而非门禁前报告时，该依据被丢弃且不判有改进', async () => {
  const row = { originalVoice: '另外子宫机留可能', gateEvaluation: { reportsUsable: true,
    beforeReportText: '{"findings":"子宫大小：长径61mm。","conclusion":"另外子宫肌瘤可能。"}',
    reportText: '{"findings":"子宫大小：长径61mm。","conclusion":"另外子宫肌瘤可能。请结合临床。"}' } };
  await analyzeGateCase(row, {}, {}, async () => ({ ok: true, outputText: JSON.stringify({
    reason: '模型误把口述当成修改前',
    changes: [{ before: '子宫机留可能', after: '子宫肌瘤可能', effect: '改进', assessment: '口述误听修正' }],
    remainingIssues: [], newIssues: [] }) }));
  const imp = row.gateEvaluation.improvement;
  assert.equal(imp.changes.length, 0);
  assert.equal(imp.droppedChanges, 1);
  assert.equal(imp.verdict, '无法判断');
  assert.match(imp.reason, /引用的是原始口述/);
});

test('部分依据引用口述时，保留可信条目并标注忽略数量', async () => {
  const row = { originalVoice: '嗯，前壁肌层有个中低回声区，直径九。', gateEvaluation: { reportsUsable: true,
    beforeReportText: '{"findings":"前壁肌层见中低回声区，直径9。","conclusion":"宫内早孕。"}',
    reportText: '{"findings":"前壁肌层见中低回声区，直径9mm。","conclusion":"宫内早孕。"}' } };
  await analyzeGateCase(row, {}, {}, async () => ({ ok: true, outputText: JSON.stringify({
    reason: '补单位',
    changes: [
      { before: '前壁肌层有个中低回声区，直径九', after: '直径9mm', effect: '改进', assessment: '引用了口述' },
      { before: '直径9。', after: '直径9mm。', effect: '改进', assessment: '补单位' }
    ], remainingIssues: [], newIssues: [] }) }));
  const imp = row.gateEvaluation.improvement;
  assert.equal(imp.verdict, '无法判断');
  assert.equal(imp.changes.length, 1);
  assert.equal(imp.changes[0].assessment, '补单位');
  assert.equal(imp.droppedChanges, 1);
  assert.match(imp.reason, /无法在对应前后报告核实，已忽略/);
});

test('概述与不存在的修改后不再采信，真实新增仍可保留', async () => {
  const row = { originalVoice: '长径47，内蒙十二毫米，宫紧36。', gateEvaluation: { reportsUsable: true,
    beforeReportText: '{"findings":"子宫大小：长径47mm。","conclusion":"宫内早孕。"}',
    reportText: '{"findings":"子宫大小：长径47mm。\\n内膜厚度12mm，宫颈长度36mm。","conclusion":"宫内早孕。"}' } };
  await analyzeGateCase(row, {}, {}, async () => ({ ok: true, outputText: JSON.stringify({
    reason: '补齐口述里的内膜与宫颈',
    changes: [
      { before: '所见中无“内膜厚度12mm，内膜回声欠均”', after: '内膜厚度12mm，内膜回声欠均', effect: '改进', assessment: '补回遗漏' },
      { before: '（无）', after: '宫颈长度36mm', effect: '改进', assessment: '补回遗漏' }
    ], remainingIssues: [], newIssues: [] }) }));
  const imp = row.gateEvaluation.improvement;
  assert.equal(imp.droppedChanges, 1);
  assert.equal(imp.verdict, '无法判断');
  assert.equal(imp.changes.length, 1);
  assert.equal(imp.changes[0].after, '宫颈长度36mm');
});

const review = async (before, after, changes, run = {}) => {
  const row = { gateEvaluation: { reportsUsable: true, beforeReportText: before, reportText: after } };
  await analyzeGateCase(row, run, {}, async () => ({ ok: true, outputText: JSON.stringify({
    reason: '模型原始说明', changes, remainingIssues: [], newIssues: ['模型未核实的问题'] }) }));
  return row.gateEvaluation.improvement;
};
const change = (before, after, effect = '变差') => ({ before, after, effect, assessment: '候选变化' });
const original = ['子宫大小：长径61mm，左右径65mm，前后径54mm', '子宫前壁肌层中低回声直径9mm。',
  '右卵巢：形态、大小回声正常', '左卵巢：形态、大小回声正常'];
const rewritten = ['子宫大小：长径 61mm，左右径 65mm，前后径 54mm', '子宫前壁肌层见中低回声区，直径 9mm。',
  '右卵巢：形态、大小回声均尚可', '左卵巢：形态、大小回声均尚可'];
const notice = '告知：如果没在产科普通或者专家门诊看，建议去早孕门诊。';

test('人工核对四处均为无变化，模型乱判也不计入改动', async () => {
  const result = await review(original.join('\n'), rewritten.join('\n'), original.map((s, i) => change(s, rewritten[i])));
  assert.equal(result.verdict, '无明显变化');
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.newIssues, []);
});

test('第2行混合变化只保留固定告知删除，模型漏报也能检出', async () => {
  for (const changes of [[], original.map((s, i) => change(s, rewritten[i], '改进'))]) {
    const result = await review(original.join('\n') + '\n' + notice, rewritten.join('\n'), changes,
      { templateParts: { conclusion: '宫内早孕。' + notice } });
    assert.equal(result.verdict, '变差');
    assert.equal(result.changes.length, 1);
    assert.equal(result.changes[0].before, notice);
    assert.match(result.reason, /固定告知/);
    assert.equal(result.newIssues.length, 1);
  }
});

test('未知标签和实质改动被标无变化时不能默认改进', async () => {
  for (const effect of ['未知', '', '无变化', '无明显变化']) {
    const result = await review('直径9mm。', '直径19mm。', [change('直径9mm。', '直径19mm。', effect)]);
    assert.equal(result.verdict, '无法判断');
  }
});

test('数值、小数点、单位、否定、程度、侧别和诊断强弱改变不会被等义过滤', async () => {
  for (const [before, after] of [['直径9mm。', '直径19mm。'], ['直径9.5mm。', '直径95mm。'],
    ['直径9mm。', '直径9cm。'], ['比值1:2。', '比值12。'], ['血流正常。', '血流尚可。'], ['未见异常。', '见异常。'], ['回声稍低。', '回声低。'],
    ['右卵巢正常。', '左卵巢正常。'], ['肌瘤可能。', '肌瘤。']]) {
    const result = await review(before, after, [change(before, after)]);
    assert.equal(result.verdict, '变差', `${before} → ${after}`);
    assert.equal(result.changes.length, 1);
  }
});

test('不能引用不存在的修改后，即使修改前是真的', async () => {
  const result = await review('直径9mm。', '直径19mm。', [change('直径9mm。', '直径90mm。', '改进')]);
  assert.equal(result.verdict, '无法判断');
  assert.deepEqual(result.changes, []);
});

test('模板中的诊断不当作固定告知，保留的告知不误报删除', async () => {
  const result = await review('宫内早孕。' + notice, notice,
    [change('宫内早孕。', '', '改进')], { templateParts: { conclusion: '宫内早孕。' + notice } });
  assert.equal(result.verdict, '有改进');
  assert.equal(result.changes.length, 1);
});
