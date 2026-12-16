import { analyzeGateCase } from './gateImprovement.js';
import { selectAnalysisModel } from '../../public/analysisModel.js';
import { callModel } from '../modelClient.js';
import { loadModels } from '../configStore.js';
import { loadComparePrompts, saveLabProgress, saveLabRun } from './labStore.js';
import { summarizeIssues } from './labCompare.js';
import { renderPrompt } from './labRunner.js';

/**
 * 用大模型做对比分析：替代纯正则的 compareCase。
 *
 * 思路：
 *   把「原始口述 / 场景一输出 / 场景二输出 / 院内正确报告」四份文本按批喂给模型，
 *   让模型给出问题详情（含"是哪一步出的问题"），再按行号合并回 run.results[].issues。
 *   某批失败时明确标记未评测成功；旧版规则兜底不再用于问题判定。
 */

/**
 * 推理模型会先输出一大段思考，额度给小了正文会被挤空（实测 20000 仍被千问 / glm 的
 * reasoning 吃光，报「只返回思考内容」）。评测输出是结构化 JSON，预算给足到 32000；
 * 模型自己配了更大的「最大输出长度」时以模型配置为准。
 */
const MIN_ANALYSIS_TOKENS = 32000;
/** 一次分析调用最长等 5 分钟（默认 120 秒对批量分析太短） */
const ANALYSIS_TIMEOUT_MS = 300000;
export const DEFAULT_BATCH_SIZE = 5;

const SCOPES = new Set(['场景一', '场景二', '无法判断']);
const TYPES = new Set(['信息丢失', '信息编造', '写错不一致', '格式不合规', '调用失败']);
const SEVERITIES = new Set(['高', '中', '低']);

/** 组装单条样例的文本块 */
export function buildCaseBlock(result, index) {
  const findings = result.scenario2Findings || extractFindings(result.scenario2Output);
  const conclusion = result.scenario2Conclusion || extractConclusion(result.scenario2Output);
  const schemaLine = result.s1SchemaValid !== undefined
    ? `◆ 场景一 Schema 校验：${result.s1SchemaValid ? 'Schema ✓' : `Schema ✗: ${(result.s1SchemaErrors || []).slice(0, 5).map(e => `${e.path || '$'}: ${e.message}`).join('；')}`}`
    : '';
  const structuredLine = result.scenario1StructuredData
    ? ['◆ 场景一结构化 JSON：', JSON.stringify(result.scenario1StructuredData, null, 2)]
    : [];
  const lines = [
    `【样例 ${index}｜行号 ${result.rowNumber}】`,
    '◆ 原始口述：',
    String(result.originalVoice || '').trim() || '（空）',
    '◆ 场景一输出（清洗后口述）：',
    String(result.scenario1ProcessedText || '').trim() || '（空）',
    ...(schemaLine ? [schemaLine] : []),
    ...structuredLine,
    '◆ 场景二输出（模型报告）：',
    `findings：${String(findings || '').trim() || '（空）'}`,
    `conclusion：${String(conclusion || '').trim() || '（空）'}`,
    '◆ 场景一原始输出（用于核对格式、空结果及回退）：',
    String(result.scenario1Output ?? '（未记录）'),
    '◆ 场景二原始输出：',
    String(result.scenario2Output ?? '（未记录）'),
    `◆ 调用状态：${JSON.stringify({ scenario1Status: result.scenario1Status, scenario1Error: result.scenario1Error, scenario2Status: result.scenario2Status, scenario2Error: result.scenario2Error })}`,
    '◆ 院内正确报告：',
    String(result.finalReport || '').trim() || '（空）'
  ];
  return lines.join('\n');
}

function extractFindings(raw) {
  const parsed = safeJson(raw);
  return parsed?.findings ?? parsed?.findingsText ?? '';
}

function extractConclusion(raw) {
  const parsed = safeJson(raw);
  return parsed?.conclusion ?? parsed?.conclusionText ?? '';
}

function safeJson(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  try {
    return JSON.parse(fence ? fence[1].trim() : value);
  } catch {
    return null;
  }
}

/** 去掉代码块围栏 */
function stripFences(text) {
  const value = String(text || '').trim();
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return (fence ? fence[1] : value).trim();
}

/**
 * 容错解析模型输出：
 * 1) 直接 JSON.parse（complete=true，说明输出完整可信）
 * 2) 输出被截断时，把 cases 数组里已经完整的对象抢救出来（complete=false，缺的样例不敢当成「没问题」）
 */
export function parseAnalysisJson(raw) {
  const text = stripFences(raw);
  if (!text) return null;
  const direct = safeJson(text);
  if (direct && Array.isArray(direct.cases)) return { ...normalizeResult(direct), complete: true };
  const salvaged = salvageCases(text);
  return salvaged ? { ...normalizeResult(salvaged), complete: false } : null;
}

/** 扫描 "cases": [ … ]，逐个取出已经闭合的 {...} 对象 */
function salvageCases(text) {
  const anchor = text.indexOf('"cases"');
  if (anchor < 0) return null;
  let i = text.indexOf('[', anchor);
  if (i < 0) return null;
  i += 1;
  const cases = [];
  while (i < text.length) {
    const ch = text[i];
    if (ch === ']') break;
    if (ch !== '{') { i += 1; continue; }
    const start = i;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (; i < text.length; i += 1) {
      const cur = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (cur === '\\') escaped = true;
        else if (cur === '"') inStr = false;
        continue;
      }
      if (cur === '"') inStr = true;
      else if (cur === '{') depth += 1;
      else if (cur === '}') {
        depth -= 1;
        if (depth === 0) { i += 1; break; }
      }
    }
    if (depth !== 0) break; // 最后一个对象没写完，丢弃
    const obj = safeJson(text.slice(start, i));
    if (obj) cases.push(obj);
  }
  return cases.length ? { cases } : null;
}

function normalizeResult(parsed) {
  return {
    cases: (parsed.cases || []).filter(item => Array.isArray(item?.issues)
      && item.issues.every(issue => issue && typeof issue.description === 'string' && issue.description.trim()))
      .map(item => ({
      rowNumber: Number(item?.rowNumber),
      verdict: String(item?.verdict || '').trim(),
      issues: normalizeIssues(item?.issues)
    })).filter(item => Number.isFinite(item.rowNumber))
  };
}

/** 收敛模型返回的问题字段，保证前端拿到的结构稳定 */
export function normalizeIssues(list) {
  if (!Array.isArray(list)) return [];
  return list.map(raw => {
    const fix = String(raw?.fix ?? raw?.suggestion ?? '').trim();
    return {
      scope: SCOPES.has(raw?.scope) ? raw.scope : '无法判断',
      type: TYPES.has(raw?.type) ? raw.type : '写错不一致',
      severity: SEVERITIES.has(raw?.severity) ? raw.severity : '中',
      attribution: String(raw?.attribution || '').trim(),
      ruleEvidence: String(raw?.ruleEvidence || '').trim(),
      description: [raw?.attribution ? `【${raw.attribution}】` : '', String(raw?.description || '').trim()].filter(Boolean).join(' '),
      expected: String(raw?.expected || '').trim(),
      actual: String(raw?.actual || '').trim(),
      evidence: [raw?.ruleEvidence, raw?.evidence].filter(Boolean).join('；'),
      fix,
      // 兼容导出 Excel / 旧结构
      suggestion: fix
    };
  }).filter(item => item.description);
}

/** 拼好「问题详情」提示词（导出以便单测） */
export function buildIssuePrompt(prompts, run, cases) {
  return renderPrompt(prompts.issuePrompt, {
    scenario1Prompt: run.scenario1?.promptTemplate || '（空）',
    scenario2Prompt: run.scenario2?.promptTemplate || '（空）',
    cases: `${cases}\n\n◆ 本次任务模板快照：\n${JSON.stringify({ templateText: run.templateText ?? '（未记录）', templateParts: run.templateParts ?? null })}`
  });
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function pickModel(models, run, modelId) {
  return selectAnalysisModel(models, modelId);
}

/**
 * 第二道复核：把初评清单交给模型再审一遍。
 * 复核失败或解析不出来时返回 null，主流程继续用初评结果，不会因复核失败而丢结果。
 */
async function reviewBatch({ cases, parsed, prompts, run, model, maxTokens, modelCaller }) {
  try {
    const issuesJson = JSON.stringify({
      cases: parsed.cases.map(item => ({ rowNumber: item.rowNumber, issues: item.issues }))
    }, null, 1);
    const prompt = renderPrompt(prompts.reviewPrompt, {
      scenario1Prompt: run.scenario1?.promptTemplate || '（空）',
      scenario2Prompt: run.scenario2?.promptTemplate || '（空）',
      cases,
      issuesJson
    });
    const result = await modelCaller(model, prompt, { maxTokens });
    if (!result?.ok) return null;
    const reviewed = parseAnalysisJson(result.outputText);
    return reviewed && reviewed.cases.length ? reviewed : null;
  } catch {
    return null;
  }
}

/** 最多重试/拆分两层，避免模型持续不配合时无限调用 */
const MAX_RETRY_DEPTH = 2;

/** 复核结果只做"就地覆盖"，不允许收缩覆盖范围（模型偶尔会漏写行，整批替换会把漏掉的行一起丢掉） */
function mergeCoverage(base, patch) {
  const index = new Map(base.cases.map(item => [String(item.rowNumber), item]));
  for (const item of patch.cases) index.set(String(item.rowNumber), item);
  return { cases: [...index.values()], complete: base.complete };
}

/** 把模型返回的案例写回 results，返回已覆盖的行数与漏掉的行 */
function applyCases(parsed, items, rowIndex) {
  const returned = new Set();
  let applied = 0;
  for (const item of parsed.cases) {
    const target = rowIndex.get(String(item.rowNumber));
    if (!target || !items.includes(target) || returned.has(String(item.rowNumber))) continue;
    target.issues = item.issues;
    target.issuesSource = 'model';
    returned.add(String(item.rowNumber));
    applied += 1;
  }
  return { applied, missing: items.filter(item => !returned.has(String(item.rowNumber))) };
}

function mergeOutcomes(left, right, fallbackFailure, retried) {
  const uncovered = [...left.uncovered, ...right.uncovered];
  return {
    applied: left.applied + right.applied,
    cleared: left.cleared + right.cleared,
    uncovered,
    failure: uncovered.length ? (left.failure || right.failure || fallbackFailure) : '',
    retried: Boolean(retried || left.retried || right.retried)
  };
}

/**
 * 分析一批样例。
 *
 * 失败恢复策略（模型偶尔会漏写某一行或输出被截断，不能因此把整批样例作废）：
 *   1) 完全解析不出 JSON      → 拆半重试
 *   2) 只漏了部分行            → 只对漏掉的那几行单独重试
 *   3) 整批一条都没匹配上      → 拆半重试
 * 最多重试两层；仍未覆盖的行标记评测失败，并计入 failedRows，不再保留规则兜底。
 *
 * 返回 { applied, cleared, uncovered, failure, retried }：
 *   applied  已套用模型结果的样例数
 *   cleared  按「无明显问题」清空的样例数（当前恒为 0，保留字段兼容）
 *   uncovered 仍未覆盖（评测失败）的样例
 *   retried  本批是否触发过重试
 */
async function analyzeItems({ items, prompts, run, model, maxTokens, modelCaller, rowIndex, depth = 0 }) {
  const cases = items.map((item, index) => buildCaseBlock(item, index + 1)).join('\n\n');
  const prompt = buildIssuePrompt(prompts, run, cases);
  let parsed = null;
  let failure = '';
  try {
    const result = await modelCaller(model, prompt, { maxTokens });
    if (!result?.ok) {
      failure = result?.error || '模型调用失败';
    } else {
      parsed = parseAnalysisJson(result.outputText);
      if (!parsed) failure = '模型返回内容无法解析为 JSON';
      else if (!parsed.complete) failure = '模型输出被截断';
    }
  } catch (error) {
    failure = error?.message || String(error);
  }

  // ① 完全没有可用结果 → 拆半重试（批次太大导致超时/截断）
  if (!parsed) {
    if (items.length > 1 && depth < MAX_RETRY_DEPTH) {
      const mid = Math.ceil(items.length / 2);
      const left = await analyzeItems({ items: items.slice(0, mid), prompts, run, model, maxTokens, modelCaller, rowIndex, depth: depth + 1 });
      const right = await analyzeItems({ items: items.slice(mid), prompts, run, model, maxTokens, modelCaller, rowIndex, depth: depth + 1 });
      return mergeOutcomes(left, right, failure, true);
    }
    return { applied: 0, cleared: 0, uncovered: items, failure, retried: depth > 0 };
  }

  const truncated = !parsed.complete;

  // 第二道复核：把初评清单当"待审材料"再交给模型审一遍（删误报、去重、改归因、补漏报）。
  // 单次调用不稳定（同一提示词两次跑结果会不同），复核能显著收敛。
  // 复核只允许"就地覆盖"，不允许减少覆盖范围。
  if (prompts.reviewPrompt) {
    const reviewed = await reviewBatch({ cases, parsed, prompts, run, model, maxTokens, modelCaller });
    if (reviewed) parsed = mergeCoverage(parsed, reviewed);
  }

  const { applied, missing } = applyCases(parsed, items, rowIndex);

  if (missing.length && depth < MAX_RETRY_DEPTH) {
    // ② 只漏了部分行 → 只重试漏掉的行（整批重跑太浪费，且拆半会重复分析已成功的行）
    if (missing.length < items.length) {
      const retry = await analyzeItems({ items: missing, prompts, run, model, maxTokens, modelCaller, rowIndex, depth: depth + 1 });
      return {
        applied: applied + retry.applied,
        cleared: retry.cleared,
        uncovered: retry.uncovered,
        failure: retry.uncovered.length
          ? (retry.failure || '模型未返回全部案例，漏行标记评测失败')
          : '',
        retried: true
      };
    }
    // ③ 整批一条都没匹配上 → 拆半重试
    if (items.length > 1) {
      const mid = Math.ceil(items.length / 2);
      const left = await analyzeItems({ items: items.slice(0, mid), prompts, run, model, maxTokens, modelCaller, rowIndex, depth: depth + 1 });
      const right = await analyzeItems({ items: items.slice(mid), prompts, run, model, maxTokens, modelCaller, rowIndex, depth: depth + 1 });
      return mergeOutcomes(left, right, failure, true);
    }
  }

  const uncoveredFailure = missing.length
    ? (truncated
      ? '模型输出被截断，漏掉的样例重试后仍未返回，标记评测失败'
      : '模型未返回全部案例，漏行重试后仍未返回，标记评测失败')
    : '';
  return { applied, cleared: 0, uncovered: missing, failure: uncoveredFailure, retried: depth > 0 };
}

/**
 * 用模型重新分析一份测试记录。
 * 每批结束即落盘；某批失败计入 failedBatches，仅在全批评测成功后发布统计。
 */
export async function analyzeRun({
  dataDir,
  run,
  modelId = '',
  batchSize = DEFAULT_BATCH_SIZE,
  modelCaller = callModel,
  onProgress = null
}) {
  if (!run) throw new Error('任务不存在');
  if (run.status !== 'completed') throw new Error('请等测试跑完再做模型分析');
  // 防重复：同一条记录已有进行中的分析就直接拒绝，否则两份分析会互相覆盖进度和结果
  //（超过 15 分钟没落盘视为僵死，允许重来）
  if (run.analysis?.status === 'running') {
    const since = new Date(run.analysis.updatedAt || run.analysis.startedAt || 0).getTime();
    if (Number.isFinite(since) && Date.now() - since < 15 * 60 * 1000) {
      throw new Error('这条记录正在分析中，请等它跑完再点');
    }
  }
  const results = Array.isArray(run.results) ? run.results : [];
  if (!results.length) throw new Error('该记录没有样例结果');

  const prompts = await loadComparePrompts(dataDir);
  const models = await loadModels(dataDir);
  const model = pickModel(models, run, modelId);
  if (!model) throw new Error('没有可用模型，请先在「模型配置」中新增');

  const size = Math.max(1, Math.min(Math.floor(Number(batchSize)) || DEFAULT_BATCH_SIZE, 20));
  const batches = chunk(results, size);
  const rowIndex = new Map(results.map(item => [String(item.rowNumber), item]));
  const maxTokens = Math.max(Number(model.maxTokens) || 0, MIN_ANALYSIS_TOKENS);
  // 分析单次耗时长（推理模型），给足超时；否则会像 8 例/批那样 120 秒就被掐断
  const analysisModel = { ...model, timeoutMs: Math.max(ANALYSIS_TIMEOUT_MS, Number(model.timeoutMs) || 0) };

  // 旧版未参与分析的样例使用规则兜底；现在重评时清空旧判定，避免混入上次结果。
  for (const item of results) {
    item.issues = [];
    item.issuesSource = 'pending';
    if (item.gateEvaluation) item.gateEvaluation.improvement = { status: 'pending', verdict: '无法判断', reason: '等待模型对比' };
  }
  run.summary = null;
  run.evaluationPolicy = 'model-only';

  run.analysis = {
    status: 'running',
    modelId: model.id,
    modelName: model.name,
    batchSize: size,
    totalBatches: batches.length,
    doneBatches: 0,
    failedBatches: 0,
    retriedBatches: 0,
    analyzedCases: 0,
    failedRows: [],
    promptsUpdatedAt: prompts.updatedAt || '',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    error: ''
  };

  const persist = async () => {
    run.analysis.updatedAt = new Date().toISOString();
    await saveLabRun(dataDir, run);
    await saveLabProgress(dataDir, run);
    if (onProgress) onProgress(run.analysis);
  };

  await persist();

  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const outcome = await analyzeItems({
      items: batch,
      prompts,
      run,
      model: analysisModel,
      maxTokens,
      modelCaller,
      rowIndex
    });

    for (const item of batch.filter(item => item.gateEvaluation)) {
      await analyzeGateCase(item, run, analysisModel, modelCaller);
      await persist();
    }
    if (outcome.retried) run.analysis.retriedBatches += 1;
    if (outcome.uncovered.length) {
      for (const item of outcome.uncovered) item.issuesSource = 'failed';
      run.analysis.failedBatches += 1;
      run.analysis.failedRows.push(...outcome.uncovered.map(item => item.rowNumber));
      if (!run.analysis.error && outcome.failure) run.analysis.error = outcome.failure;
    } else {
      run.analysis.doneBatches += 1;
    }
    run.analysis.analyzedCases += outcome.applied + outcome.cleared;
    // 同一行可能被多批碰到，去重后再落盘
    run.analysis.failedRows = [...new Set(run.analysis.failedRows)];
    run.analysis.lastBatch = {
      index: index + 1,
      ok: !outcome.uncovered.length,
      applied: outcome.applied,
      cleared: outcome.cleared,
      retried: Boolean(outcome.retried)
    };
    run.summary = null;
    await persist();
  }

  run.analysis.status = run.analysis.analyzedCases === results.length ? 'completed'
    : run.analysis.analyzedCases > 0 ? 'partial' : 'failed';
  run.analysis.finishedAt = new Date().toISOString();
  if (run.analysis.status === 'failed' && !run.analysis.error) {
    run.analysis.error = '全部批次都失败了，建议换一个模型或调小批次样例数后重试';
  }
  run.summary = run.analysis.status === 'completed' ? { ...summarizeIssues(results), source: 'model' } : null;
  await persist();
  return run;
}
