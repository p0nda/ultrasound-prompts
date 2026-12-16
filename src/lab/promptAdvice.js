import { DEFAULT_ADVICE_PROMPT } from './comparePrompts.js';
import { selectAnalysisModel } from '../../public/analysisModel.js';
import { buildCaseBlock } from './compareAnalysis.js';
import { callModel } from '../modelClient.js';
import { loadModels } from '../configStore.js';
import { loadComparePrompts } from './labStore.js';
import { renderPrompt } from './labRunner.js';
import { getModelSummary, modelIssues } from '../../public/evaluationState.js';

const SCOPES = ['场景一', '场景二'];

function truncate(text, max = 240) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 把一次测试的 issues 按场景 + 类型汇总，并挑出典型样例 */
export function summarizeIssues(run, exampleLimit = 5) {
  const byScope = { 场景一: new Map(), 场景二: new Map(), 无法判断: new Map() };
  const examples = { 场景一: [], 场景二: [], 无法判断: [] };
  const totals = { 场景一: 0, 场景二: 0, 无法判断: 0 };

  for (const item of run.results || []) {
    for (const issue of item.issues || []) {
      const scope = SCOPES.includes(issue.scope) ? issue.scope : '无法判断';
      const type = issue.type || '其他';
      byScope[scope].set(type, (byScope[scope].get(type) || 0) + 1);
      totals[scope] += 1;
      if (examples[scope].length < exampleLimit) {
        examples[scope].push({
          rowNumber: item.rowNumber,
          type,
          description: issue.description || '',
          expected: issue.expected || issue.evidence || '',
          actual: issue.actual || '',
          evidence: issue.evidence || '',
          originalVoice: item.originalVoice || '',
          scenario1Output: item.scenario1ProcessedText || '',
          finalReport: item.finalReport || '',
          scenario2Output: item.scenario2Findings || item.scenario2Output || ''
        });
      }
    }
  }
  return { byScope, examples, totals };
}

function formatCounts(map) {
  const entries = [...map.entries()].sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '  （无）';
  return entries.map(([type, count]) => `  - ${type}：${count} 次`).join('\n');
}

function formatExamples(run, scope, list) {
  if (!list.length) return '  （无）';
  return list.map((item, index) => {
    const lines = [`  ${index + 1}. 【行 ${item.rowNumber}·${item.type}】${truncate(item.description, 160)}`];
    if (item.expected) lines.push(`     应为：${truncate(item.expected, 200)}`);
    if (item.actual) lines.push(`     实际：${truncate(item.actual, 200)}`);
    else if (item.evidence) lines.push(`     依据：${truncate(item.evidence, 200)}`);
    if (scope === '场景一') {
      lines.push(`     原始口述：${truncate(item.originalVoice, 150)}`);
      lines.push(`     场景一输出：${truncate(item.scenario1Output, 150)}`);
    } else {
      lines.push(`     院内正确报告：${truncate(item.finalReport, 200)}`);
      lines.push(`     场景二输出：${truncate(item.scenario2Output, 200)}`);
    }
    return lines.join('\n');
  }).join('\n');
}

/** 构造发给模型的分析提示词 */
export function buildAdvicePrompt(run, summary) {
  return renderPrompt(DEFAULT_ADVICE_PROMPT, {
    scenario1Prompt: run.scenario1?.promptTemplate || '（空）',
    scenario2Prompt: run.scenario2?.promptTemplate || '（空）',
    issuesJson: buildAdviceIssuesJson(run)
  });
}

/**
 * 把一次测试的问题整理成紧凑 JSON，供「修改建议」提示词的 {issuesJson} 使用。
 * 只保留判断所需字段，并对长文本截断，避免把提示词撑爆。
 */
export function buildAdviceIssuesJson(run) {
  const cases = [];
  for (const item of run.results || []) {
    const issues = (item.issues || []).map(issue => ({ ...issue }));
    if (!issues.length) continue;
    cases.push({
      rowNumber: item.rowNumber,
      originalVoice: item.originalVoice || '',
      scenario2Conclusion: item.scenario2Conclusion || '',
      caseEvidence: buildCaseBlock(item, cases.length + 1),
      issues
    });
  }
  return JSON.stringify({ totalCases: (run.results || []).length, promptScheme: run.promptScheme,
    scenario1Prompt: run.scenario1?.promptTemplate, scenario2Prompt: run.scenario2?.promptTemplate,
    templateText: run.templateText, templateParts: run.templateParts, cases }, null, 1);
}

/**
 * 生成提示词修改建议：用模型分析本次测试的问题 + 当前提示词。
 * 模型优先级：显式传入 modelId → 场景二所用模型 → 任一启用模型。
 * 提示词模板优先用配置页里的 advicePrompt；没配就用内置模板。
 */
export async function generatePromptAdvice({ dataDir, run, modelId = '', template = '', modelCaller = callModel }) {
  const summary = summarizeIssues(run);
  if (!summary.totals['场景一'] && !summary.totals['场景二'] && !summary.totals['无法判断']) {
    throw new Error('本次测试没有检出问题，无需修改提示词');
  }
  if (!getModelSummary(run)) throw new Error('请先完成整批模型评测，再生成提示词修改建议');
  run = { ...run, results: (run.results || []).map(item => ({ ...item, issues: modelIssues(item) })) };

  const models = await loadModels(dataDir);
  const model = selectAnalysisModel(models, modelId);
  if (!model) throw new Error('没有可用模型来生成建议，请先在「模型配置」中新增');

  let promptTemplate = String(template || '').trim();
  if (!promptTemplate) {
    const prompts = await loadComparePrompts(dataDir);
    promptTemplate = prompts.advicePrompt || '';
  }
  const prompt = promptTemplate
    ? renderPrompt(promptTemplate, {
      scenario1Prompt: run.scenario1?.promptTemplate || '（空）',
      scenario2Prompt: run.scenario2?.promptTemplate || '（空）',
      issuesJson: buildAdviceIssuesJson(run)
    })
    : buildAdvicePrompt(run, summary);
  // 推理模型额度给小了正文会被思考过程挤空。
  // 这条建议要输出「改动清单 + 两份完整提示词全文」，正文长、耗时长，额度和超时都要给足。
  const adviceModel = { ...model, timeoutMs: Math.max(420000, Number(model.timeoutMs) || 0) };
  const result = await modelCaller(adviceModel, prompt, { maxTokens: Math.max(32000, Number(model.maxTokens) || 4000) });
  if (!result.ok) throw new Error(result.error || '生成建议失败');
  const advice = String(result.outputText || '').trim();
  if (!advice) throw new Error('模型没有返回建议内容');
  // 万一还是拿到原始接口响应，别把它当建议塞给用户
  if (/^\s*\{[\s\S]*"choices"\s*:/.test(advice)) {
    throw new Error('模型正文为空（返回了原始接口响应），请把模型「最大输出长度」调大后重试');
  }

  return {
    advice,
    runId: run.id,
    promptScheme: run.promptScheme || null,
    modelName: model.name,
    counts: {
      scope1: summary.totals['场景一'],
      scope2: summary.totals['场景二'],
      unknown: summary.totals['无法判断']
    },
    durationMs: result.durationMs || 0
  };
}
