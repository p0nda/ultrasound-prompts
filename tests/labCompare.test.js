import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareCase,
  extractNumberTokens,
  extractReportFields,
  parseChineseSequence,
  summarizeIssues
} from '../src/lab/labCompare.js';

test('中文数字串按医生口述习惯还原', () => {
  assert.deepEqual(parseChineseSequence('五四五三四零'), [54, 53, 40]);
  assert.deepEqual(parseChineseSequence('二九二零十七'), [29, 20, 17]);
  assert.deepEqual(parseChineseSequence('二六'), [26]);
  assert.deepEqual(parseChineseSequence('三二'), [32]);
});

test('从口述中抽取数值（中文 + 阿拉伯）', () => {
  const nums = extractNumberTokens('子宫五四五三四零，内膜厚九，宫颈二六');
  for (const value of [54, 53, 40, 26]) {
    assert.ok(nums.includes(value), `应包含 ${value}`);
  }
});

test('抽取报告字段', () => {
  const fields = extractReportFields(
    '子宫：经阴道检查，子宫前位，大小：长径54mm，左右径53mm，前后径40mm。\n内膜厚度9mm。\n宫内IUD：无。\n宫颈长度26mm。'
  );
  assert.equal(fields['子宫大小'], '长径54mm，左右径53mm，前后径40mm');
  assert.equal(fields['内膜厚度'], '9mm');
  assert.equal(fields['宫颈长度'], '26mm');
  assert.equal(fields['宫内IUD'], '无');
});

test('场景一：识别修正后的数值编造', () => {
  const issues = compareCase({
    originalVoice: '子宫五四五三四零',
    finalReport: '长径54mm，左右径53mm，前后径40mm',
    processedText: '子宫大小：长径54mm，左右径53mm，前后径40mm，宫颈长度88mm',
    scenario2Text: '{"findings":"长径54mm，左右径53mm，前后径40mm，宫颈长度88mm","conclusion":""}'
  });
  assert.ok(issues.some(item => item.scope === '场景一' && item.type === '信息编造'));
});

test('场景一：谐音锚点丢失可被识别', () => {
  const issues = compareCase({
    originalVoice: '左卵槽二九二零十七，宫紧二六',
    finalReport: '',
    processedText: '宫颈长度26mm',
    scenario2Text: '{"findings":"宫颈长度26mm","conclusion":""}'
  });
  assert.ok(issues.some(item => item.scope === '场景一' && item.type === '锚点丢失' && item.evidence === '卵巢'));
});

test('引导词（提示/结论/诊断）不计入锚点丢失', () => {
  const issues = compareCase({
    originalVoice: '好，提示啊，结论就是子宫、双附近未见明显异常',
    finalReport: '超声提示：子宫、双附件未见明显异常',
    processedText: '超声提示：子宫、双附件未见明显异常',
    scenario2Text: '{"findings":"子宫、双附件未见明显异常","conclusion":"子宫、双附件未见明显异常"}'
  });
  assert.ok(issues.every(item => item.type !== '锚点丢失'));
});

test('盆腔描述语义等价时不报字段不一致', () => {
  const issues = compareCase({
    originalVoice: '盆腔积液未见明显积液',
    finalReport: '子宫：大小正常。\n盆腔积液：未见明显积液。',
    processedText: '盆腔积液：未见明显积液',
    scenario2Text: '{"findings":"盆腔积液：无。","conclusion":""}'
  });
  assert.ok(issues.every(item => !(item.type === '字段不一致' && item.description.includes('盆腔'))));
});

test('完全一致的样例不产生问题', () => {
  const issues = compareCase({
    originalVoice: '子宫前位，大小五四五三四零，内膜厚九',
    finalReport: '子宫前位，长径54mm，左右径53mm，前后径40mm，内膜厚度9mm。',
    processedText: '子宫前位，大小：长径54mm，左右径53mm，前后径40mm，内膜厚度9mm',
    scenario2Text: '{"findings":"子宫前位，长径54mm，左右径53mm，前后径40mm，内膜厚度9mm。","conclusion":""}'
  });
  assert.equal(issues.length, 0);
});

test('谐音语境词后的单字数值也能抽取，且不拆散多位数', () => {
  const nums = extractNumberTokens('嗯，内蒙九毫米，宫紧二六，后陷凹十');
  for (const value of [9, 26, 10]) {
    assert.ok(nums.includes(value), `应包含 ${value}`);
  }
  assert.ok(!nums.includes(2), '「宫紧二六」不应拆出多余的 2');
  assert.deepEqual(extractNumberTokens('前后径四十'), [40], '「四十」不应拆出多余的 4');
});

test('场景二：口述保留谐音写法时不误报数值遗漏', () => {
  const issues = compareCase({
    originalVoice: '嗯，内蒙九毫米，宫紧二六',
    finalReport: '内膜厚度9mm；宫颈长度：26mm。',
    // 场景一没有把「内蒙」纠成「内膜」，数值仍应被还原出来
    processedText: '内蒙九毫米，宫紧二六',
    scenario2Text: '{"findings":"内膜厚度9mm，宫颈长度26mm","conclusion":""}'
  });
  assert.ok(
    issues.every(item => item.type !== '信息遗漏'),
    `不应误报遗漏，实际：${JSON.stringify(issues.map(item => item.description))}`
  );
});

test('占位描述不会把上一行的尾巴（如 mm）粘进来', () => {
  const fields = extractReportFields(
    '宫颈长度:41mm\n子宫右后壁肌层中低回声区：73*65*56mm，后壁下段肌层中低回声区：33*25*22mm'
  );
  assert.ok(fields['占位描述'].startsWith('子宫右后壁'), `实际：${fields['占位描述']}`);
  assert.ok(!/\dmm子?宫/.test(fields['占位描述']), '不应含有上一行残留');
});

test('占位描述仅措辞不同（肌层/突起/一个）时不报字段不一致', () => {
  const issues = compareCase({
    originalVoice: '前壁突起中低回声区七八七七八二',
    finalReport: '子宫左前壁突起中低回声区：78*77*62mm',
    processedText: '左前壁肌层突起中低回声区：78*77*62mm',
    scenario2Text: '{"findings":"左前壁突起一个中低回声区：78*77*62mm","conclusion":""}'
  });
  assert.ok(
    issues.every(item => !(item.type === '字段不一致' && item.description.includes('低回声区'))),
    `实际：${JSON.stringify(issues.map(i => i.description))}`
  );
});

test('字段不一致的问题带有「应为 / 实际」对照，且差异可读', () => {
  const issues = compareCase({
    originalVoice: '子宫大小长径五七',
    finalReport: '右卵巢：大小41*40*28mm',
    processedText: '右卵巢：大小41*40*28mm',
    scenario2Text: '{"findings":"右卵巢：大小22*10*9mm","conclusion":""}'
  });
  const target = issues.find(item => item.type === '字段不一致' && item.description.includes('右侧卵巢'));
  assert.ok(target, `应检出右卵巢不一致：${JSON.stringify(issues.map(i => i.description))}`);
  assert.equal(target.expected, '右卵巢：41*40*28mm');
  assert.equal(target.actual, '右卵巢：22*10*9mm');
  assert.ok(target.fix, '应给出怎么改');
});

test('附件弱回声尺寸可跨写法比对', () => {
  const issues = compareCase({
    originalVoice: '右侧低回声',
    finalReport: '右侧低回声：大小41*40*28mm',
    processedText: '右侧低回声：大小41*40*28mm',
    scenario2Text: '{"findings":"右侧附件弱回声：41*40*28mm","conclusion":""}'
  });
  assert.ok(
    issues.every(item => !(item.description.includes('附件'))),
    `写法不同但尺寸一致，不应报不一致：${JSON.stringify(issues.map(i => i.description))}`
  );
});

test('问题汇总统计', () => {
  const summary = summarizeIssues([
    { issues: [{ scope: '场景一', type: '信息丢失', severity: '高' }] },
    { issues: [{ scope: '场景二', type: '字段缺失', severity: '高' }] },
    { issues: [] }
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.casesWithIssue, 2);
  assert.equal(summary.issueRate, '67%');
});
