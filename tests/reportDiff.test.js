import test from 'node:test';
import assert from 'node:assert/strict';
import { diffReportText, buildReportDiff } from '../src/lab/reportDiff.js';

test('纯写法差异不算差别，不产生任何标记', () => {
  const result = diffReportText('子宫前位。内膜 8mm。', '子宫前位。内膜8mm。');
  assert.equal(result.hasDiff, false);
  assert.equal(result.stats.add + result.stats.del + result.stats.change, 0);
});

test('整句缺失标记为 del，正式报告侧不出现', () => {
  const result = diffReportText(
    '子宫质地欠均。目前子宫及双卵巢未见明显异常占位。',
    '子宫质地欠均。'
  );
  assert.equal(result.stats.del, 1);
  assert.ok(result.generated.some(piece => piece.kind === 'del' && piece.text.includes('未见明显异常占位')));
  assert.ok(!result.final.some(piece => piece.text.includes('未见明显异常占位')));
});

test('近义词替换在两侧分别标出，并携带对方的写法', () => {
  const result = diffReportText('宫腔内等回声。', '宫腔内中等回声。');
  // 生成侧没有字符被删，整句被标为「被改写」，peer 给出正式报告多出的字
  const mod = result.generated.find(piece => piece.kind === 'mod');
  assert.ok(mod, '生成报告侧应标出被改写的片段');
  assert.ok(mod.text.includes('等回声'));
  assert.equal(mod.peer.trim(), '中', '应给出正式报告多写的字');

  const add = result.final.find(piece => piece.kind === 'add');
  assert.ok(add, '正式报告侧应标出新增的字');
  assert.equal(add.text.trim(), '中');
  assert.equal(add.peer.trim(), '', '纯插入没有对应被删的字');
});

test('两侧都有字符被删时，逐段标注', () => {
  const result = diffReportText('边界清。', '边界尚清。');
  assert.ok(result.generated.some(piece => piece.kind === 'mod' || piece.kind === 'del'));
  assert.ok(result.final.some(piece => piece.kind === 'add'));
  assert.ok(result.hasDiff);
});

test('数值变化整段标注，不碎成单字', () => {
  const result = diffReportText('大小 28*20*18mm。', '大小 31*22*20mm。');
  const del = result.generated.find(piece => piece.kind === 'del');
  assert.ok(del.text.includes('28*20*18mm'), '应整段标出，而不是逐个字符');
  assert.ok(result.final.some(piece => piece.kind === 'add' && piece.text.includes('31*22*20mm')));
});

test('句子调换顺序不产生假的删除/新增', () => {
  const result = diffReportText(
    '可见条状血流信号。内见几枚小无回声。',
    '内见几枚小无回声。可见条状血流信号。'
  );
  assert.equal(result.stats.add, 0, '顺序调整不应记为新增');
  assert.equal(result.stats.del, 0, '顺序调整不应记为删除');
});

test('左右卵巢是独立项，不会被配成一对', () => {
  const result = diffReportText(
    '左卵巢：大小 28*20*18mm。右卵巢：大小 30*21*19mm。',
    '左卵巢：大小 31*22*20mm。右卵巢：大小 30*21*19mm。'
  );
  assert.equal(result.stats.change, 1);
  assert.equal(result.stats.add, 0);
  assert.equal(result.stats.del, 0);
});

test('两边都为空时不报差异', () => {
  const result = diffReportText('', '');
  assert.equal(result.hasDiff, false);
  assert.equal(result.rows.length, 0);
});

test('一边为空时整段算新增', () => {
  const result = diffReportText('', '子宫前位。');
  assert.equal(result.stats.add, 1);
  assert.ok(result.hasDiff);
});

test('buildReportDiff 分别给出所见与结论的差异', () => {
  const diff = buildReportDiff({
    genFindings: '宫腔内等回声。',
    finalFindings: '宫腔内中等回声。',
    genConclusion: '子宫质地欠均。目前子宫及双卵巢未见明显异常占位。',
    finalConclusion: '子宫质地欠均。'
  });
  assert.ok(diff.findings.hasDiff);
  assert.ok(diff.conclusion.hasDiff);
  assert.equal(diff.conclusion.stats.del, 1);
  assert.ok(diff.totals.change >= 1);
  assert.ok(diff.totals.del >= 1);
});

test('buildReportDiff 两份完全一致时 hasDiff 为 false', () => {
  const diff = buildReportDiff({
    genFindings: '子宫位置：前位。',
    finalFindings: '子宫位置：前位。',
    genConclusion: '子宫质地欠均。',
    finalConclusion: '子宫质地欠均。'
  });
  assert.equal(diff.hasDiff, false);
  assert.equal(diff.totals.add + diff.totals.del + diff.totals.change, 0);
});

test('buildReportDiff 只在所见有差异时 hasDiff 为 true、结论侧为 false', () => {
  const diff = buildReportDiff({
    genFindings: '子宫位置：前位。',
    finalFindings: '子宫位置：后位。',
    genConclusion: '',
    finalConclusion: ''
  });
  assert.equal(diff.hasDiff, true);
  assert.equal(diff.conclusion.hasDiff, false);
});
