import crypto from 'node:crypto';
import path from 'node:path';
import { callModel } from '../modelClient.js';
import { readJsonFile, writeJsonFile } from '../jsonFile.js';
import { parseReportResult } from '../lab/labCompare.js';
import { formatReportText } from '../lab/reportText.js';
import { evaluateGateResult } from '../lab/gateEvaluation.js';
import { validateSchema } from '../validation/jsonSchema.js';
import { auditCase } from '../validation/clinicalAssertions.js';
import { resolveHarness } from './registry.js';

const QUOTA_ERROR_RE = /429|402|403|额度|限额|quota|too many|rate limit|Insufficient Balance/i;

export function renderPromptTemplate(template, values = {}) {
  return String(template || '').replace(/\{(\w+)\}/g, (match, key) => {
    if (Object.hasOwn(values, key)) return String(values[key] ?? '');
    return match;
  });
}

function extractBalancedJsonObject(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * 解析 Stage 1 输出，自动兼容 structured_json（schema_v2.json）与 open_text（processed_text）。
 */
export function parseStage1Output(raw, expectedMode = 'auto') {
  const value = String(raw ?? '').trim();
  if (!value) {
    return {
      mode: expectedMode === 'auto' ? 'unknown' : expectedMode,
      parseOk: false,
      strictJson: false,
      hadCodeFence: false,
      repairedFromText: false,
      structuredData: null,
      processedText: '',
      canonicalText: '',
      thinkOut: '',
      parseError: '输出为空'
    };
  }

  const fenceMatch = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const hadCodeFence = Boolean(fenceMatch);
  const candidate = fenceMatch ? fenceMatch[1].trim() : value;

  let parsed = null;
  let repairedFromText = false;
  let parseError = '';

  try {
    parsed = JSON.parse(candidate);
  } catch (err) {
    parseError = err.message;
    const salvaged = extractBalancedJsonObject(candidate);
    if (salvaged) {
      try {
        parsed = JSON.parse(salvaged);
        repairedFromText = true;
        parseError = '';
      } catch (err2) {
        parseError = err2.message;
      }
    }
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const strictJson = !hadCodeFence && !repairedFromText;
    const looksStructured = Object.hasOwn(parsed, 'schema_version')
      || (Object.hasOwn(parsed, 'uterus') && Object.hasOwn(parsed, 'adnexa') && Object.hasOwn(parsed, 'conclusions'));
    const hasOpenTextKey = typeof parsed.processed_text === 'string'
      || typeof parsed.processedText === 'string'
      || typeof parsed.text === 'string';

    if (looksStructured || (expectedMode === 'structured_json' && !hasOpenTextKey)) {
      const canonical = JSON.stringify(parsed, null, 2);
      const compact = JSON.stringify(parsed);
      return {
        mode: 'structured_json',
        parseOk: true,
        strictJson,
        hadCodeFence,
        repairedFromText,
        structuredData: parsed,
        processedText: compact,
        canonicalText: canonical,
        thinkOut: typeof parsed.thinkOut === 'string' ? parsed.thinkOut : '',
        parseError: ''
      };
    }

    if (hasOpenTextKey) {
      const text = String(parsed.processed_text ?? parsed.processedText ?? parsed.text ?? '').trim();
      return {
        mode: 'open_text',
        parseOk: Boolean(text),
        strictJson,
        hadCodeFence,
        repairedFromText,
        structuredData: null,
        processedText: text,
        canonicalText: text,
        thinkOut: typeof parsed.thinkOut === 'string' ? parsed.thinkOut : '',
        parseError: text ? '' : 'processed_text 为空'
      };
    }

    // 其他对象结构
    return {
      mode: expectedMode === 'auto' ? 'structured_json' : expectedMode,
      parseOk: true,
      strictJson,
      hadCodeFence,
      repairedFromText,
      structuredData: parsed,
      processedText: JSON.stringify(parsed),
      canonicalText: JSON.stringify(parsed, null, 2),
      thinkOut: '',
      parseError: ''
    };
  }

  if (expectedMode === 'open_text') {
    return {
      mode: 'open_text',
      parseOk: false,
      strictJson: false,
      hadCodeFence,
      repairedFromText: false,
      structuredData: null,
      processedText: candidate,
      canonicalText: candidate,
      thinkOut: '',
      parseError: parseError || '非合法 JSON，按纯文本回退'
    };
  }

  return {
    mode: expectedMode === 'auto' ? 'unknown' : expectedMode,
    parseOk: false,
    strictJson: false,
    hadCodeFence,
    repairedFromText: false,
    structuredData: null,
    processedText: '',
    canonicalText: '',
    thinkOut: '',
    parseError: parseError || '输出不是 JSON 对象'
  };
}

/** 对 Stage 2 结果同时兼容 findingsText/conclusionText 与 findings/conclusion，并提取 thinkOut */
export function parseStage2Output(raw) {
  const parsed = parseReportResult(raw);
  if (!parsed) return null;
  let thinkOut = '';
  const value = String(raw || '').trim();
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  try {
    const obj = JSON.parse(fence ? fence[1].trim() : value);
    if (obj && typeof obj.thinkOut === 'string') thinkOut = obj.thinkOut;
  } catch {
    // 忽略
  }
  return { ...parsed, thinkOut };
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const guarded = promise.then(
    val => { clearTimeout(timer); return val; },
    err => { clearTimeout(timer); throw err; }
  );
  guarded.catch(() => {});
  return Promise.race([
    guarded,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]);
}

async function safeInvoke(modelCaller, modelConfig, prompt, options = {}) {
  const budgetMs = Math.max(30000, Number(options.timeoutMs || modelConfig?.timeoutMs) || 0) + 15000;
  try {
    const res = await withTimeout(
      modelCaller(modelConfig, prompt, {
        maxTokens: options.maxTokens || modelConfig.maxTokens,
        ...options
      }),
      budgetMs,
      `模型调用超时（等待超过 ${Math.round(budgetMs / 1000)} 秒）`
    );
    return {
      ok: Boolean(res?.ok),
      outputText: String(res?.outputText || ''),
      error: String(res?.error || ''),
      durationMs: Number(res?.durationMs || 0),
      httpStatus: Number(res?.httpStatus || 0),
      gate: res?.gate ?? null,
      beforeReportText: res?.beforeReportText || '',
      reportCompare: res?.reportCompare ?? null,
      reportCompareError: res?.reportCompareError || '',
      comparisonSource: res?.comparisonSource || ''
    };
  } catch (err) {
    return {
      ok: false,
      outputText: '',
      error: err?.message || String(err),
      durationMs: 0,
      httpStatus: 0
    };
  }
}

export async function runSingleCase(caseItem, ctx) {
  const harness = typeof ctx.harness === 'string'
    ? await resolveHarness(ctx.harness, ctx.repoRoot)
    : (ctx.harness || await resolveHarness('v2-structured', ctx.repoRoot));

  const gateEnabled = Boolean(ctx.gateSettings?.enabled && ctx.gateSettings?.baseUrl);
  const gateContext = gateEnabled
    ? {
        systemSourceNo: String(ctx.gateSettings.systemSourceNo || 'UIS'),
        traceId: `gate-${crypto.randomUUID()}`
      }
    : null;
  const effectiveModel = base => (gateContext
    ? { ...base, baseUrl: ctx.gateSettings.baseUrl, timeoutMs: Math.max(60000, Number(base?.timeoutMs) || 0) }
    : base);

  const model1 = effectiveModel(ctx.model1);
  const model2 = effectiveModel(ctx.model2 || ctx.model1);
  const modelCaller = ctx.modelCaller || callModel;
  const gateOptions = gateContext ? { gateContext } : {};
  const callOptions1 = {
    sceneCode: 'SPEECH_TO_TEXT',
    ...(ctx.maxTokens ? { maxTokens: ctx.maxTokens } : {}),
    ...gateOptions
  };
  const callOptions2 = {
    sceneCode: 'VOICE_REPORT_GENERATE',
    ...(ctx.maxTokens ? { maxTokens: ctx.maxTokens } : {}),
    ...gateOptions
  };

  const defaultTemplate = ctx.template || { id: '', name: '', findings: '', conclusion: '', content: '' };
  const schemaText = ctx.schema ? JSON.stringify(ctx.schema) : '';
  const harnessTrace = {
    harnessId: harness.id,
    retryCount: 0,
    retryImproved: false,
    templateSelected: defaultTemplate.name || defaultTemplate.id || '',
    templateAutoSelected: false,
    transforms: [],
    notes: []
  };

  let voiceText = String(caseItem.voiceText ?? caseItem.voice ?? caseItem.originalVoice ?? '').trim();
  let cleanPromptTemplate = String(ctx.cleanPrompt || '');
  let genPromptTemplate = String(ctx.genPrompt || '');

  if (typeof harness.beforeClean === 'function') {
    const patch = await harness.beforeClean({
      caseItem,
      voiceText,
      cleanPromptTemplate,
      template: defaultTemplate,
      schema: ctx.schema || null,
      harnessOptions: ctx.harnessOptions || {},
      harnessTrace
    });
    if (patch?.voiceText !== undefined) voiceText = patch.voiceText;
    if (patch?.cleanPromptTemplate !== undefined) cleanPromptTemplate = patch.cleanPromptTemplate;
  }

  const s1Prompt = renderPromptTemplate(cleanPromptTemplate, {
    voiceInfo: voiceText,
    templateInfo: defaultTemplate.content || '',
    templateFindings: defaultTemplate.findings || '',
    templateConclusion: defaultTemplate.conclusion || '',
    schema: schemaText
  });

  if (ctx.dryRun) {
    const s2PreviewPrompt = renderPromptTemplate(genPromptTemplate, {
      structuredData: '<STAGE_1_OUTPUT>',
      voiceInfo: '<STAGE_1_OUTPUT>',
      processedText: '<STAGE_1_OUTPUT>',
      originalVoice: voiceText,
      templateInfo: defaultTemplate.content || '',
      templateFindings: defaultTemplate.findings || '',
      templateConclusion: defaultTemplate.conclusion || '',
      schema: schemaText
    });
    return {
      idx: caseItem.idx ?? caseItem.rowNumber,
      rowNumber: caseItem.rowNumber ?? caseItem.idx ?? 1,
      dryRun: true,
      originalVoice: voiceText,
      finalReport: caseItem.finalReport || '',
      s1PromptPreview: s1Prompt,
      s2PromptPreview: s2PreviewPrompt,
      harnessId: harness.id,
      harnessTrace
    };
  }

  // ---- Stage 1 ----
  let s1Call = await safeInvoke(modelCaller, model1, s1Prompt, callOptions1);
  let stage1Parsed = parseStage1Output(s1Call.outputText, ctx.expectedMode || (ctx.schema ? 'structured_json' : 'auto'));
  let schemaValidation = (ctx.schema && stage1Parsed.mode === 'structured_json' && stage1Parsed.structuredData)
    ? validateSchema(ctx.schema, stage1Parsed.structuredData)
    : null;

  if (typeof harness.afterClean === 'function') {
    const afterCleanRes = await harness.afterClean({
      caseItem,
      voiceText,
      s1Prompt,
      s1Call,
      stage1Parsed,
      schemaValidation,
      schema: ctx.schema || null,
      expectedMode: ctx.expectedMode || (ctx.schema ? 'structured_json' : 'auto'),
      harnessOptions: ctx.harnessOptions || {},
      harnessTrace,
      validateSchema,
      parseStage1Output,
      callClean: async (retryPrompt) => safeInvoke(modelCaller, model1, retryPrompt, callOptions1)
    });
    if (afterCleanRes?.s1Call) s1Call = afterCleanRes.s1Call;
    if (afterCleanRes?.stage1Parsed) stage1Parsed = afterCleanRes.stage1Parsed;
    if (afterCleanRes?.schemaValidation !== undefined) schemaValidation = afterCleanRes.schemaValidation;
  }

  // ---- Template Selection ----
  let activeTemplate = defaultTemplate;
  if (typeof harness.selectTemplate === 'function') {
    const picked = await harness.selectTemplate({
      caseItem,
      stage1Parsed,
      defaultTemplate,
      templateMap: ctx.templateMap || null,
      templateAutoSelect: Boolean(ctx.templateAutoSelect),
      harnessOptions: ctx.harnessOptions || {},
      harnessTrace
    });
    if (picked) {
      activeTemplate = picked;
      harnessTrace.templateSelected = picked.name || picked.id || '';
    }
  }

  // ---- Stage 2 ----
  const stage1InputForS2 = stage1Parsed.canonicalText || stage1Parsed.processedText || voiceText;
  if (typeof harness.beforeGenerate === 'function') {
    const genPatch = await harness.beforeGenerate({
      caseItem,
      stage1Parsed,
      activeTemplate,
      genPromptTemplate,
      harnessOptions: ctx.harnessOptions || {},
      harnessTrace
    });
    if (genPatch?.genPromptTemplate !== undefined) genPromptTemplate = genPatch.genPromptTemplate;
  }

  const s2Prompt = renderPromptTemplate(genPromptTemplate, {
    structuredData: stage1InputForS2,
    voiceInfo: stage1InputForS2,
    processedText: stage1InputForS2,
    originalVoice: voiceText,
    templateInfo: activeTemplate.content || '',
    templateFindings: activeTemplate.findings || '',
    templateConclusion: activeTemplate.conclusion || '',
    schema: schemaText
  });

  let s2Call = await safeInvoke(modelCaller, model2, s2Prompt, callOptions2);
  let stage2Parsed = parseStage2Output(s2Call.outputText);
  let findings = stage2Parsed?.findings || '';
  let conclusion = stage2Parsed?.conclusion || '';
  const thinkOut = stage2Parsed?.thinkOut || '';

  if (typeof harness.afterGenerate === 'function') {
    const afterGenRes = await harness.afterGenerate({
      caseItem,
      voiceText,
      stage1Parsed,
      s2Call,
      stage2Parsed,
      findings,
      conclusion,
      harnessOptions: ctx.harnessOptions || {},
      harnessTrace
    });
    if (afterGenRes?.findings !== undefined) findings = afterGenRes.findings;
    if (afterGenRes?.conclusion !== undefined) conclusion = afterGenRes.conclusion;
    if (afterGenRes?.stage2Parsed !== undefined) stage2Parsed = afterGenRes.stage2Parsed;
  }

  const scenario1Status = s1Call.ok && s1Call.outputText ? '成功' : '失败';
  const scenario2Status = s2Call.ok && s2Call.outputText ? '成功' : '失败';
  const scenario2ReportText = formatReportText({ findings, conclusion });

  const record = {
    idx: caseItem.idx ?? caseItem.rowNumber ?? 1,
    rowNumber: caseItem.rowNumber ?? caseItem.idx ?? 1,
    originalVoice: voiceText,
    finalReport: String(caseItem.finalReport || ''),
    baselineS1: caseItem.baselineS1 || '',
    baselineS2: caseItem.baselineS2 || '',
    baselineReview: caseItem.baselineReview || '',
    templateId: activeTemplate.id || '',
    templateName: activeTemplate.name || '',
    harnessId: harness.id,
    harnessTrace,
    scenario1Output: s1Call.outputText,
    scenario1ProcessedText: stage1Parsed.processedText || (s1Call.ok ? '' : voiceText),
    scenario1Mode: stage1Parsed.mode,
    scenario1StructuredData: stage1Parsed.structuredData,
    s1ParseOk: stage1Parsed.parseOk,
    s1StrictJson: stage1Parsed.strictJson,
    s1ParseError: stage1Parsed.parseError || '',
    s1SchemaValid: schemaValidation ? schemaValidation.valid : undefined,
    s1SchemaErrors: schemaValidation ? schemaValidation.errors : undefined,
    scenario1Status,
    scenario1Error: s1Call.ok ? (s1Call.outputText ? '' : '模型返回为空') : s1Call.error,
    scenario1DurationMs: s1Call.durationMs,
    scenario2Output: s2Call.outputText,
    scenario2Findings: findings,
    scenario2Conclusion: conclusion,
    scenario2ThinkOut: thinkOut,
    scenario2ReportText,
    scenario2Status,
    scenario2Error: s2Call.ok ? (s2Call.outputText ? '' : '模型返回为空') : s2Call.error,
    scenario2DurationMs: s2Call.durationMs,
    issues: [],
    issuesSource: 'pending'
  };

  if (gateContext) {
    record.generationRoute = 'gate-only';
    record.speechGate = s1Call.gate;
    record.reportGate = s2Call.gate;
    record.beforeReportText = s2Call.beforeReportText;
    record.reportCompare = s2Call.reportCompare;
    record.reportCompareError = s2Call.reportCompareError;
    record.comparisonSource = s2Call.comparisonSource;
    record.reportHttpStatus = s2Call.httpStatus;
    record.gateEvaluation = evaluateGateResult(record, { ...gateContext, hospitalSOID: model1.hospitalSOID });
  }

  let clinicalAudit;
  if (typeof harness.evaluateCase === 'function') {
    clinicalAudit = await harness.evaluateCase({
      record,
      stage1Parsed,
      schemaValidation,
      stage2Parsed,
      schema: ctx.schema || null
    });
  } else {
    clinicalAudit = auditCase({
      originalVoice: voiceText,
      stage1Ok: scenario1Status === '成功',
      stage1Raw: s1Call.outputText,
      stage1Parsed,
      schemaValidation,
      stage2Ok: scenario2Status === '成功',
      stage2Parsed,
      findings,
      conclusion
    });
  }
  record.clinicalAudit = clinicalAudit;
  return record;
}

function isQuotaError(errText) {
  return QUOTA_ERROR_RE.test(String(errText || ''));
}

export async function runPipeline(options) {
  const {
    cases = [],
    cleanPrompt,
    genPrompt,
    schema = null,
    expectedMode = 'auto',
    harness = 'v2-structured',
    harnessOptions = {},
    repoRoot = process.cwd(),
    model1,
    model2 = null,
    template = null,
    templateMap = null,
    templateAutoSelect = false,
    gateSettings = null,
    maxTokens = 0,
    concurrency = 2,
    rounds = 1,
    outFile = '',
    resume = false,
    force = false,
    dryRun = false,
    modelCaller = callModel,
    onProgress = null
  } = options;

  const resolvedHarness = typeof harness === 'string'
    ? await resolveHarness(harness, repoRoot)
    : harness;

  const totalRounds = Math.max(1, Math.floor(Number(rounds) || 1));
  const size = Math.max(1, Math.min(Number(concurrency) || 2, 16));

  let existingByKey = new Map();
  if (resume && outFile && !force) {
    const prev = await readJsonFile(outFile, null);
    if (prev && Array.isArray(prev.results)) {
      for (const r of prev.results) {
        if (r && r.scenario1Status === '成功' && r.scenario2Status === '成功' && !isQuotaError(r.scenario1Error + r.scenario2Error)) {
          const key = `${r.round ?? 1}:${r.rowNumber}`;
          existingByKey.set(key, r);
        }
      }
    }
  }

  const workItems = [];
  for (let round = 1; round <= totalRounds; round += 1) {
    for (const c of cases) {
      const rowNumber = c.rowNumber ?? c.idx ?? 1;
      const key = `${round}:${rowNumber}`;
      workItems.push({ round, caseItem: c, rowNumber, key });
    }
  }

  const resultsMap = new Map(existingByKey);
  const pending = workItems.filter(w => !resultsMap.has(w.key));
  const startedAt = new Date().toISOString();
  let quotaStopped = false;

  const saveCheckpoint = async (status = 'running') => {
    if (!outFile) return;
    const results = workItems
      .map(w => resultsMap.get(w.key))
      .filter(Boolean);
    await writeJsonFile(outFile, {
      status,
      startedAt,
      updatedAt: new Date().toISOString(),
      harnessId: resolvedHarness.id,
      rounds: totalRounds,
      totalTasks: workItems.length,
      completedTasks: results.length,
      quotaStopped,
      results
    });
  };

  if (outFile && !dryRun) await saveCheckpoint('running');

  let index = 0;
  while (index < pending.length && !quotaStopped) {
    const slice = pending.slice(index, index + size);
    const batch = await Promise.all(slice.map(async w => {
      const res = await runSingleCase(w.caseItem, {
        cleanPrompt,
        genPrompt,
        schema,
        expectedMode,
        harness: resolvedHarness,
        harnessOptions,
        repoRoot,
        model1,
        model2: model2 || model1,
        template,
        templateMap,
        templateAutoSelect,
        gateSettings,
        maxTokens,
        dryRun,
        modelCaller
      });
      return { ...res, round: w.round };
    }));

    for (const r of batch) {
      const key = `${r.round}:${r.rowNumber}`;
      resultsMap.set(key, r);
      if (isQuotaError(r.scenario1Error) || isQuotaError(r.scenario2Error)) {
        quotaStopped = true;
      }
      if (onProgress) {
        onProgress({
          completed: resultsMap.size,
          total: workItems.length,
          latest: r
        });
      }
    }
    if (outFile && !dryRun) await saveCheckpoint('running');
    index += size;
  }

  const orderedResults = workItems
    .map(w => resultsMap.get(w.key))
    .filter(Boolean);

  // 如果是多轮评测，只保留第 1 轮在 results 兼容视图里或汇总稳定度统计
  let stability = null;
  if (totalRounds > 1 && !dryRun) {
    const byCase = new Map();
    for (const r of orderedResults) {
      const arr = byCase.get(r.rowNumber) || [];
      arr.push(r);
      byCase.set(r.rowNumber, arr);
    }
    const perCase = [];
    let stablePass = 0;
    let stableFail = 0;
    let jitter = 0;
    for (const [rowNumber, arr] of byCase.entries()) {
      const passedCount = arr.filter(x => x.clinicalAudit?.passed).length;
      if (passedCount === arr.length) stablePass += 1;
      else if (passedCount === 0) stableFail += 1;
      else jitter += 1;
      perCase.push({ rowNumber, passedRounds: passedCount, totalRounds: arr.length });
    }
    stability = { totalCases: perCase.length, rounds: totalRounds, stablePass, stableFail, jitter, perCase };
  }

  const finishedAt = new Date().toISOString();
  const payload = {
    status: quotaStopped ? 'quota_stopped' : 'completed',
    startedAt,
    finishedAt,
    harnessId: resolvedHarness.id,
    rounds: totalRounds,
    totalTasks: workItems.length,
    completedTasks: orderedResults.length,
    quotaStopped,
    stability,
    results: orderedResults
  };
  if (outFile && !dryRun) await writeJsonFile(outFile, payload);
  return payload;
}
