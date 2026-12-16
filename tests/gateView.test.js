import test from 'node:test';
import assert from 'node:assert/strict';
import { renderGatePanel, needsGateReview, gateVerdictOf, summarizeGateVerdicts } from '../public/gateView.js';

const rowsOf = html => [...html.matchAll(/第 (\d+) 行/g)].map(m => m[1]);

/** verdict 三档 + 未完成/失败，覆盖筛选要用的全部分类 */
const verdictRun = () => {
  const mk = (rowNumber, verdict, status = 'completed') => ({ rowNumber,
    originalVoice: `口述${rowNumber}`, finalReport: '参考',
    gateEvaluation: { status: '可用', processedText: '清洗', improvement: { status, verdict } } });
  return { gateSettings: { enabled: true }, results: [
    mk(1, '有改进'), mk(2, '有改进'), mk(3, '变差'), mk(4, '无明显变化'), mk(5, '无法判断', 'failed')
  ] };
};

test('页面保留服务失败并转义服务返回的 HTML', () => {
  const item = { rowNumber: 2, gateEvaluation: { status: '门禁不可用',
    reportText: '<script>alert(1)</script>', reason: 'clean_speech_not_captured' } };
  const html = renderGatePanel({ gateSettings: { enabled: true }, results: [item] }, true);
  assert.equal(needsGateReview(item), true);
  assert.ok(html.includes('clean_speech_not_captured'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(html.includes('<script>'), false);
  assert.ok(renderGatePanel({}).includes('未进行门禁评测'));
});

test('门禁对比只输出 6 列表格，前后报告分列并转义', () => {
  const html = renderGatePanel({ gateSettings: { enabled: true }, results: [{ rowNumber: 7,
    originalVoice: '口述', finalReport: '参考报告', generationRoute: 'gate-only', gateEvaluation: {
      status: '可用', processedText: '清洗后', reportCompare: { changed: true, draft: { findings: '<img>', conclusion: '' }, final: { findings: '内膜6mm', conclusion: '' } }
    } }] });
  for (const head of ['原始口述', '清洗后口述', '院内参考报告', '门禁前报告', '门禁后报告', '门禁效果分析']) {
    assert.match(html, new RegExp(`<th>${head}</th>`));
  }
  assert.match(html, /id="gateCompareTable"/);
  assert.match(html, /服务标记已改写/);
  assert.equal((html.match(/<th>/g) || []).length, 6);
  assert.doesNotMatch(html, /<img>/);
});

test('门禁效果分析列展示分析模型的结论、修改依据与残留/新增问题', () => {
  const html = renderGatePanel({ gateSettings: { enabled: true }, analysis: { modelName: 'deepseek' }, results: [{
    rowNumber: 3, originalVoice: '口述', finalReport: '参考', gateEvaluation: {
      status: '可用', processedText: '清洗', reportCompare: { changed: true,
        draft: { findings: '正常', conclusion: '' }, final: { findings: '厚8mm', conclusion: '' } },
      improvement: { status: 'completed', verdict: '有改进', reason: '补回厚度', modelName: 'deepseek',
        changes: [{ before: '正常', after: '厚8mm', assessment: '修复遗漏' }], remainingIssues: [], newIssues: ['新增一句'] }
    }
  }] });
  assert.match(html, /有改进/);
  assert.match(html, /补回厚度/);
  assert.match(html, /修复遗漏/);
  assert.match(html, /残留问题：未发现/);
  assert.match(html, /新增问题：新增一句/);
  assert.match(html, /deepseek/);
});

test('门禁效果分类：未评测/失败/不合法结论统一归入「无法判断」', () => {
  assert.equal(gateVerdictOf({ gateEvaluation: { improvement: { status: 'completed', verdict: '变差' } } }), '变差');
  assert.equal(gateVerdictOf({ gateEvaluation: { improvement: { status: 'failed', verdict: '有改进' } } }), '无法判断');
  assert.equal(gateVerdictOf({ gateEvaluation: {} }), '无法判断');
  assert.equal(gateVerdictOf({}), '无法判断');
  assert.deepEqual(summarizeGateVerdicts(verdictRun().results),
    { 有改进: 2, 无明显变化: 1, 变差: 1, 无法判断: 1 });
});

test('可按有改进 / 无明显变化 / 变差筛选查看，统计条目即筛选按钮', () => {
  const run = verdictRun();
  const all = renderGatePanel(run);
  for (const [value, label, count] of [['all', '全部', 5], ['有改进', '有改进', 2],
    ['无明显变化', '无明显变化', 1], ['变差', '变差', 1], ['无法判断', '无法判断或未完成', 1]]) {
    assert.match(all, new RegExp(`data-gate-verdict="${value}"[^>]*>${label} ${count}<`));
  }
  assert.match(all, /class="scope-btn on" data-gate-verdict="all"/);
  assert.match(all, /当前展示 5 \/ 5 条/);
  assert.deepEqual(rowsOf(all), ['1', '2', '3', '4', '5']);
  assert.deepEqual(rowsOf(renderGatePanel(run, false, '有改进')), ['1', '2']);
  assert.deepEqual(rowsOf(renderGatePanel(run, false, '变差')), ['3']);
  assert.deepEqual(rowsOf(renderGatePanel(run, false, '无明显变化')), ['4']);
  assert.deepEqual(rowsOf(renderGatePanel(run, false, '无法判断')), ['5']);
  assert.match(renderGatePanel(run, false, '变差'), /class="scope-btn on" data-gate-verdict="变差"/);
  assert.match(renderGatePanel(run, false, '变差'), /当前展示 1 \/ 5 条（已筛选：变差）/);
});

test('筛选后无样例时给出对应空态；历史详情不渲染可点按钮', () => {
  const run = verdictRun();
  assert.ok(renderGatePanel(run, false, '无明显变化').includes('第 4 行'));
  const onlyBetter = { gateSettings: { enabled: true }, results: run.results.filter(i => gateVerdictOf(i) === '有改进') };
  assert.match(renderGatePanel(onlyBetter, false, '变差'), /没有「变差」的样例/);
  const staticHtml = renderGatePanel(run, false, 'all', false);
  assert.doesNotMatch(staticHtml, /data-gate-verdict/);
  assert.match(staticHtml, /有改进 2 · 无明显变化 1 · 变差 1 · 无法判断或未完成 1/);
});
