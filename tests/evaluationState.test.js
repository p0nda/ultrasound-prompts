import test from 'node:test';
import assert from 'node:assert/strict';
import { getModelSummary, evaluationLabel, caseEvaluationLabel } from '../public/evaluationState.js';

test('旧规则、部分评测和评测中记录的统计不能显示为有效占比', () => {
  const summary = { source: 'model', issueRate: '50%', total: 2 };
  const completed = { status: 'completed', caseCount: 2, summary, analysis: { status: 'completed', analyzedCases: 2 } };
  assert.equal(getModelSummary(completed).issueRate, '50%');
  for (const run of [
    { ...completed, summary: { issueRate: '100%' } },
    { ...completed, analysis: { status: 'running', analyzedCases: 2 } },
    { ...completed, analysis: { status: 'partial', analyzedCases: 1 } },
    { ...completed, analysis: { status: 'completed', analyzedCases: 1 } }
  ]) assert.equal(getModelSummary(run), null);
  assert.match(evaluationLabel({ status: 'completed' }), /历史.*评测/);
});

test('没有问题列表的待评测、失败和旧规则样例不能标成通过', () => {
  assert.equal(caseEvaluationLabel({ issuesSource: 'model', issues: [] }), '通过');
  assert.equal(caseEvaluationLabel({ issuesSource: 'pending', issues: [] }), '待评测');
  assert.equal(caseEvaluationLabel({ issuesSource: 'failed', issues: [] }), '评测失败');
  assert.match(caseEvaluationLabel({ issuesSource: 'rule', issues: [] }), /历史.*评测/);
});

test('门禁运行状态不能误标为院内直连生成', () => {
  const gateSettings = { enabled: true };
  assert.equal(evaluationLabel({ status: 'running', gateSettings }), '门禁生成与质控中');
  assert.equal(evaluationLabel({ status: 'interrupted', gateSettings }), '门禁生成与质控已中断');
  assert.equal(evaluationLabel({ status: 'failed', gateSettings }), '门禁生成与质控失败');
  assert.equal(evaluationLabel({ status: 'running', gateSettings: { enabled: false } }), '院内生成中');
});
