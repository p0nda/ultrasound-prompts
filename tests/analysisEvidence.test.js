import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIssuePrompt, buildCaseBlock } from '../src/lab/compareAnalysis.js';
import { buildAdviceIssuesJson } from '../src/lab/promptAdvice.js';
import { DEFAULT_ISSUE_PROMPT } from '../src/lab/comparePrompts.js';

test('分析收到运行时模板和无法解析的原始输出', () => {
  const run = { templateText: '模板标记：默认前位', templateParts: { conclusion: '默认结论标记' } };
  const row = { rowNumber: 2, scenario1Output: '原始纠错输出', scenario2Output: '非JSON报告原文' };
  const prompt = buildIssuePrompt({ issuePrompt: DEFAULT_ISSUE_PROMPT }, run, buildCaseBlock(row, 1));
  for (const value of ['模板标记：默认前位', '默认结论标记', '原始纠错输出', '非JSON报告原文']) assert.ok(prompt.includes(value), value);
});

test('建议收到完整案例和归因，不截断规则证据', () => {
  const evidence = '原句'.repeat(200);
  const data = JSON.parse(buildAdviceIssuesJson({ templateText: '默认模板', results: [{ rowNumber: 2, originalVoice: '原始口述', scenario2Conclusion: '报告结论', issues: [{ description: '问题', evidence, attribution: '提示词缺陷' }] }] }));
  assert.equal(data.cases[0].originalVoice, '原始口述');
  assert.equal(data.cases[0].scenario2Conclusion, '报告结论');
  assert.equal(data.cases[0].issues[0].evidence, evidence);
  assert.equal(data.cases[0].issues[0].attribution, '提示词缺陷');
});

test('分析模型默认选直连 DeepSeek，拒绝停用和不存在的显式模型', async () => {
  const { selectAnalysisModel } = await import('../public/analysisModel.js');
  const models = [{ id: 'inside', baseUrl: 'https://gateway.test', model: 'deepseek' }, { id: 'outside', baseUrl: 'https://api.deepseek.com' }, { id: 'disabled', baseUrl: 'https://api.deepseek.com', enabled: false }];
  assert.equal(selectAnalysisModel(models).id, 'outside');
  assert.equal(selectAnalysisModel(models, 'inside').id, 'inside');
  assert.throws(() => selectAnalysisModel(models, 'disabled'), /停用/);
  assert.throws(() => selectAnalysisModel(models, 'missing'), /不存在/);
  assert.equal(selectAnalysisModel([models[0]]).id, 'inside');
  assert.throws(() => selectAnalysisModel([]), /评测模型/);
  assert.throws(() => selectAnalysisModel([{ id: 'cp', adapter: 'copilot', baseUrl: 'http://127.0.0.1:16254' }]), /评测模型/);
});
