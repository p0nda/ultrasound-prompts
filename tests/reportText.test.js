import test from 'node:test';
import assert from 'node:assert/strict';
import { extractReportParts, formatReportText, scenario2ReportText, decorateRunResults, stripDuplicatedConclusionInFindings } from '../src/lab/reportText.js';

test('标准双字段 JSON 拆成所见与提示', () => {
  const raw = JSON.stringify({ findings: '【子宫】【经阴道】\n子宫位置：前位。', conclusion: '右卵巢内实质样结构。' });
  assert.deepEqual(extractReportParts(raw), {
    findings: '【子宫】【经阴道】\n子宫位置：前位。',
    conclusion: '右卵巢内实质样结构。'
  });
});

test('院内 Copilot 的 findingsText / conclusionText 也认', () => {
  const raw = JSON.stringify({ findingsText: '子宫大小：长径 41mm', conclusionText: '子宫质地欠均。' });
  assert.deepEqual(extractReportParts(raw), { findings: '子宫大小：长径 41mm', conclusion: '子宫质地欠均。' });
});

test('内容里自带「超声所见:」「超声提示：」标题会被剥掉', () => {
  const raw = JSON.stringify({ findings: '超声所见：子宫前位', conclusion: '超声提示：未见异常' });
  assert.deepEqual(extractReportParts(raw), { findings: '子宫前位', conclusion: '未见异常' });
});

test('只给了一段文本（processed_text）时按「超声提示」切分', () => {
  const raw = JSON.stringify({ processed_text: '子宫位置：前位。右卵巢大小：24*23*17mm。超声提示：右卵巢内实质占位。' });
  assert.deepEqual(extractReportParts(raw), {
    findings: '子宫位置：前位。右卵巢大小：24*23*17mm。',
    conclusion: '右卵巢内实质占位。'
  });
});

test('纯文本（不是 JSON）也按标题切分', () => {
  const parts = extractReportParts('子宫前位，内膜 4mm。\n超声提示：子宫质地欠均。');
  assert.equal(parts.findings, '子宫前位，内膜 4mm。');
  assert.equal(parts.conclusion, '子宫质地欠均。');
});

test('Markdown 代码围栏里的 JSON 也能解析', () => {
  const raw = '```json\n{"findings":"子宫前位","conclusion":"未见异常"}\n```';
  assert.deepEqual(extractReportParts(raw), { findings: '子宫前位', conclusion: '未见异常' });
});

test('字段名不认识的 JSON 也不会原样显示 JSON', () => {
  const parts = extractReportParts('{"result":"子宫前位。超声提示：未见异常。"}');
  assert.equal(parts.findings, '子宫前位。');
  assert.equal(parts.conclusion, '未见异常。');
});

test('排版：两段齐全时输出「超声所见 / 超声提示」', () => {
  const text = scenario2ReportText({
    scenario2Output: JSON.stringify({ findings: '子宫位置：前位。', conclusion: '右卵巢内实质样结构。' })
  });
  assert.equal(text, '超声所见：\n子宫位置：前位。\n\n超声提示：\n右卵巢内实质样结构。');
});

test('排版：只有所见时不编造提示段', () => {
  assert.equal(formatReportText({ findings: '子宫前位', conclusion: '' }), '超声所见：\n子宫前位');
  assert.equal(formatReportText({ findings: '', conclusion: '未见异常' }), '超声提示：\n未见异常');
  assert.equal(formatReportText({}), '');
});

test('优先用跑批时已解析好的 findings / conclusion', () => {
  const text = scenario2ReportText({
    scenario2Findings: '已解析所见',
    scenario2Conclusion: '已解析提示',
    scenario2Output: '{"processed_text":"原始输出里的东西，不该被用上"}'
  });
  assert.equal(text, '超声所见：\n已解析所见\n\n超声提示：\n已解析提示');
});

test('机械清理：findings 末尾误抄的超声提示键名行（正文已在结论）会被删', () => {
  const findings = '羊膜分隔：见\n胎盘方位：后壁\n超声提示：胎儿A羊水过多。';
  const conclusion = '双胎，一胎头位，一胎臀位。\n胎儿A羊水过多。\n脐动脉多普勒指数见描述。';
  assert.equal(stripDuplicatedConclusionInFindings(findings, conclusion), '羊膜分隔：见\n胎盘方位：后壁');
});

test('机械清理：正文不在结论时不误删（保守判定）', () => {
  const findings = '羊膜分隔：见\n超声提示：这条结论里根本没有的话';
  const conclusion = '双胎，一胎头位，一胎臀位。';
  assert.equal(stripDuplicatedConclusionInFindings(findings, conclusion), '羊膜分隔：见\n超声提示：这条结论里根本没有的话');
});

test('机械清理：合法正文里含超声提示字样但不顶格开头，不动', () => {
  const findings = '见超声提示：注意复查';
  assert.equal(stripDuplicatedConclusionInFindings(findings, '复查'), findings);
});

test('上屏文本不再出现重复的超声提示键名行', () => {
  const text = formatReportText({
    findings: '羊膜分隔：见\n超声提示：胎儿A羊水过多。',
    conclusion: '双胎，一胎头位，一胎臀位。\n胎儿A羊水过多。\n脐动脉多普勒指数见描述。'
  });
  assert.equal((text.match(/超声提示：/g) || []).length, 1);
  assert.ok(text.startsWith('超声所见：\n羊膜分隔：见\n\n超声提示：'));
});

test('decorateRunResults 给每条结果补上可读报告文本', () => {
  const run = {
    results: [
      { rowNumber: 2, scenario2Output: JSON.stringify({ findings: 'A', conclusion: 'B' }) },
      { rowNumber: 3, scenario2Output: '' }
    ]
  };
  decorateRunResults(run);
  assert.equal(run.results[0].scenario2ReportText, '超声所见：\nA\n\n超声提示：\nB');
  assert.equal(run.results[1].scenario2ReportText, '');
});
