import crypto from 'node:crypto';
import { callModel } from '../modelClient.js';
import { loadModels } from '../configStore.js';
import { getLabCaseBatch, loadLabRun, saveLabProgress, saveLabRun } from './labStore.js';
import { evaluateGateResult, normalizeGateSettings, summarizeGateResults } from './gateEvaluation.js';
import { parseStage1Output, parseStage2Output, renderPromptTemplate, runSingleCase } from '../harness/pipeline.js';

/**
 * 双场景串联运行引擎（支持 open_text 与 structured_json + 可插拔 Harness）。
 */
export async function startLabRun({
  dataDir,
  voiceBatchId,
  scenario1,
  scenario2,
  promptScheme = null,
  evaluationModel = null,
  gateSettings = null,
  templateText = '',
  templateParts = { findings: '', conclusion: '' },
  template1Text = '',
  template1Parts = { findings: '', conclusion: '' },
  harnessId = '',
  schema = null,
  harnessOptions = {},
  repoRoot = process.cwd(),
  autoAnalyze = true,
  runId = null,
  name = '',
  concurrency = 2,
  modelCaller = callModel,
  onProgress = null,
  onPrepared = null
}) {
  let run = await loadLabRun(dataDir, runId);
  if (run && run.status === 'completed') return run;
  if (run) {
    scenario1 = run.scenario1;
    scenario2 = run.scenario2;
    gateSettings = run.gateSettings;
    templateText = run.templateText ?? templateText;
    templateParts = run.templateParts ?? templateParts;
    template1Text = run.template1Text ?? template1Text;
    template1Parts = run.template1Parts ?? template1Parts;
    voiceBatchId = run.voiceBatchId;
    harnessId = run.harnessId ?? harnessId;
  }
  const voiceBatch = await getLabCaseBatch(dataDir, voiceBatchId);
  if (!voiceBatch) throw new Error('未找到可用的样例批次');

  const models = await loadModels(dataDir);
  const model1 = models.find(item => item.id === scenario1?.modelId);
  const model2 = models.find(item => item.id === scenario2?.modelId);
  if (!model1) throw new Error('场景一未找到可用模型，请检查模型配置');
  if (!model2) throw new Error('场景二未找到可用模型，请检查模型配置');
  gateSettings = normalizeGateSettings(gateSettings, [model1, model2]);
  if (!String(scenario1?.promptTemplate || '').includes('{voiceInfo}')) {
    throw new Error('场景一提示词必须包含 {voiceInfo} 占位符');
  }
  const s2Template = String(scenario2?.promptTemplate || '');
  if (!s2Template.includes('{voiceInfo}') && !s2Template.includes('{structuredData}') && !s2Template.includes('{processedText}')) {
    throw new Error('生成报告提示词必须包含 {voiceInfo} 或 {structuredData} 占位符');
  }

  const effectiveHarnessId = harnessId || (schema || s2Template.includes('{structuredData}') ? 'v2-structured' : 'passthrough');

  const cases = (voiceBatch.cases || []).filter(item => item.status === '成功' && String(item.voiceText || '').trim());
  if (!cases.length) throw new Error('该批次没有可用的样例（口述样例需生成成功，语音直跑批次需同时有语音文本和正式报告）');

  if (!run) {
    run = {
      id: runId || `run-${crypto.randomUUID().slice(0, 8)}`,
      name: name || `${voiceBatch.kind === 'direct' ? '语音直跑' : '测试'} ${new Date().toLocaleString('zh-CN')}`,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: '',
      caseCount: cases.length,
      sourceType: voiceBatch.kind === 'direct' ? 'direct' : 'voice',
      voiceBatchId: voiceBatch.id,
      voiceBatchName: voiceBatch.name,
      promptScheme: promptScheme ? structuredClone(promptScheme) : null,
      harnessId: effectiveHarnessId,
      evaluationModel: evaluationModel ? structuredClone(evaluationModel) : null,
      evaluationPolicy: 'model-only',
      autoAnalyze: autoAnalyze !== false,
      analysis: { status: 'pending', analyzedCases: 0 },
      gateSettings,
      templateText,
      templateParts,
      template1Text,
      template1Parts,
      scenario1: {
        name: scenario1.name || '语音转文字修正',
        promptTemplate: scenario1.promptTemplate,
        modelId: model1.id,
        modelName: model1.name,
        templateId: scenario1.templateId || '',
        templateName: scenario1.templateName || ''
      },
      scenario2: {
        name: scenario2.name || '生成报告',
        promptTemplate: scenario2.promptTemplate,
        modelId: model2.id,
        modelName: model2.name,
        templateId: scenario2.templateId || '',
        templateName: scenario2.templateName || ''
      },
      results: [],
      summary: null,
      progress: makeProgress(cases.length)
    };
  } else {
    run.status = 'running';
    run.finishedAt = null;
    run.error = '';
    if (evaluationModel && !run.evaluationModel) run.evaluationModel = structuredClone(evaluationModel);
  }

  const doneSet = new Set((run.results || []).map(item => String(item.rowNumber)));
  run.progress = run.progress && run.progress.totalCases === cases.length
    ? run.progress
    : makeProgress(cases.length);
  run.progress.completedCases = run.results.length;
  run.progress.startedAt = run.startedAt;

  let writeChain = Promise.resolve();
  const persist = () => {
    run.progress.updatedAt = new Date().toISOString();
    writeChain = writeChain
      .then(() => saveLabRun(dataDir, run))
      .then(() => saveLabProgress(dataDir, run))
      .catch(err => console.error('保存 lab run 失败:', err.message));
    return writeChain;
  };

  const pending = cases.filter(item => !doneSet.has(String(item.sourceRow)));

  try {
    await persist();
    if (onPrepared) await onPrepared(run);
    const size = Math.max(1, concurrency);
    let index = 0;
    const tplObj = {
      id: scenario2.templateId || '',
      name: scenario2.templateName || '',
      content: templateText,
      findings: templateParts?.findings || '',
      conclusion: templateParts?.conclusion || ''
    };

    while (index < pending.length) {
      const slice = pending.slice(index, index + size);
      const batchResults = await Promise.all(slice.map(async caseItem => {
        run.progress.currentCase = caseItem.sourceRow;
        run.progress.stage = '场景一·语音修正 / 场景二·生成报告';
        await persist();

        // 若场景一单独绑定了不同模板，沿用旧行为将其先传入；正常情况下直接使用 runSingleCase
        const usesCustomS1Tpl = Boolean(template1Text && template1Text !== templateText);
        if (usesCustomS1Tpl || effectiveHarnessId === 'passthrough') {
          return processLegacyOrCustomCase(caseItem, {
            model1, model2, scenario1, scenario2, templateText, templateParts,
            template1Text, template1Parts, modelCaller, gateSettings,
            harnessId: effectiveHarnessId, schema, harnessOptions, repoRoot,
            onStage: async stage => {
              run.progress.currentCase = caseItem.sourceRow;
              run.progress.stage = stage;
              await persist();
            }
          });
        }

        const record = await runSingleCase({
          idx: caseItem.sourceRow,
          rowNumber: caseItem.sourceRow,
          voiceText: caseItem.voiceText,
          finalReport: caseItem.finalReport
        }, {
          cleanPrompt: scenario1.promptTemplate,
          genPrompt: scenario2.promptTemplate,
          schema,
          expectedMode: schema || s2Template.includes('{structuredData}') ? 'structured_json' : 'open_text',
          harness: effectiveHarnessId,
          harnessOptions,
          repoRoot,
          model1,
          model2,
          template: tplObj,
          gateSettings,
          modelCaller
        });
        return record;
      }));

      for (const result of batchResults) {
        run.results.push(result);
        run.progress.completedCases = run.results.length;
        run.progress.currentCase = result.rowNumber;
        if (onProgress) onProgress(run.progress);
      }
      index += size;
      await persist();
    }

    run.status = 'completed';
    run.finishedAt = new Date().toISOString();
    run.summary = null;
    delete run.progress.stage;
    if (gateSettings.enabled) run.gateSummary = summarizeGateResults(run.results);
    await persist();
    return run;
  } catch (error) {
    run.status = 'failed';
    run.error = error.message || String(error);
    run.finishedAt = new Date().toISOString();
    await persist();
    throw error;
  }
}

function makeProgress(total) {
  return {
    totalCases: total,
    completedCases: 0,
    currentCase: 0,
    stage: '',
    startedAt: null,
    updatedAt: null
  };
}

async function processLegacyOrCustomCase(caseItem, ctx) {
  if (ctx.gateSettings?.enabled && !ctx.gateContext) {
    const { baseUrl, systemSourceNo } = ctx.gateSettings;
    const gateContext = { systemSourceNo, traceId: `gate-${crypto.randomUUID()}` };
    const proxyModel = model => ({ ...model, baseUrl, timeoutMs: Math.max(60000, model.timeoutMs || 0) });
    const result = await processLegacyOrCustomCase(caseItem, {
      ...ctx, gateSettings: null, gateContext, model1: proxyModel(ctx.model1), model2: proxyModel(ctx.model2)
    });
    result.generationRoute = 'gate-only';
    result.gateEvaluation = evaluateGateResult(result, { ...gateContext, hospitalSOID: ctx.model1.hospitalSOID });
    return result;
  }
  const { model1, model2, scenario1, scenario2, templateText, templateParts,
    template1Text, template1Parts, modelCaller, schema } = ctx;
  const gateOptions = ctx.gateContext ? { gateContext: ctx.gateContext } : {};

  if (ctx.onStage) await ctx.onStage('场景一·语音修正');
  const s1Prompt = renderPromptTemplate(scenario1.promptTemplate, {
    voiceInfo: caseItem.voiceText,
    templateInfo: template1Text || templateText,
    templateFindings: template1Parts?.findings || templateParts?.findings || '',
    templateConclusion: template1Parts?.conclusion || templateParts?.conclusion || '',
    schema: schema ? JSON.stringify(schema) : ''
  });
  const s1Call = await safeCall(modelCaller, model1, s1Prompt, { sceneCode: 'SPEECH_TO_TEXT', ...gateOptions });
  const expectedMode = schema || String(scenario2.promptTemplate || '').includes('{structuredData}') ? 'structured_json' : 'open_text';
  const s1Parsed = parseStage1Output(s1Call.outputText, expectedMode);
  const processedText = s1Parsed.canonicalText || s1Parsed.processedText || caseItem.voiceText;

  if (ctx.onStage) await ctx.onStage('场景二·生成报告');
  const s2Prompt = renderPromptTemplate(scenario2.promptTemplate, {
    structuredData: processedText,
    voiceInfo: processedText,
    processedText,
    templateInfo: templateText,
    templateFindings: templateParts?.findings || '',
    templateConclusion: templateParts?.conclusion || ''
  });
  const s2Call = await safeCall(modelCaller, model2, s2Prompt, { sceneCode: 'VOICE_REPORT_GENERATE', ...gateOptions });
  const parsed = parseStage2Output(s2Call.outputText);

  const result = {
    rowNumber: caseItem.sourceRow,
    originalVoice: caseItem.voiceText,
    finalReport: caseItem.finalReport,
    scenario1Output: s1Call.outputText,
    scenario1ProcessedText: s1Parsed.processedText || caseItem.voiceText,
    scenario1Mode: s1Parsed.mode,
    scenario1StructuredData: s1Parsed.structuredData,
    scenario1Status: s1Call.ok && s1Call.outputText ? '成功' : '失败',
    scenario1Error: s1Call.ok ? (s1Call.outputText ? '' : '模型返回为空') : s1Call.error,
    scenario1DurationMs: s1Call.durationMs,
    scenario2Output: s2Call.outputText,
    scenario2Findings: parsed?.findings || '',
    scenario2Conclusion: parsed?.conclusion || '',
    scenario2Status: s2Call.ok && s2Call.outputText ? '成功' : '失败',
    scenario2Error: s2Call.ok ? (s2Call.outputText ? '' : '模型返回为空') : s2Call.error,
    scenario2DurationMs: s2Call.durationMs,
    issues: [],
    issuesSource: 'pending'
  };

  if (ctx.gateContext) {
    result.speechGate = s1Call.gate;
    result.reportGate = s2Call.gate;
    result.beforeReportText = s2Call.beforeReportText;
    result.reportCompare = s2Call.reportCompare;
    result.reportCompareError = s2Call.reportCompareError;
    result.comparisonSource = s2Call.comparisonSource;
    result.reportHttpStatus = s2Call.httpStatus;
  }

  return result;
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const guarded = promise.then(
    value => { clearTimeout(timer); return value; },
    error => { clearTimeout(timer); throw error; }
  );
  guarded.catch(() => {});
  return Promise.race([
    guarded,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]);
}

async function safeCall(modelCaller, model, prompt, extra = {}) {
  const budgetMs = Math.max(30000, Number(model?.timeoutMs) || 0) + 15000;
  try {
    const result = await withTimeout(
      modelCaller(model, prompt, { maxTokens: model.maxTokens, ...extra }),
      budgetMs,
      `模型调用超时（等待超过 ${Math.round(budgetMs / 1000)} 秒未返回，可能是网关无响应）`
    );
    return {
      ok: !!result.ok,
      outputText: String(result.outputText || ''),
      error: result.error || '',
      gate: result.gate ?? null,
      beforeReportText: result.beforeReportText || '',
      reportCompare: result.reportCompare ?? null,
      reportCompareError: result.reportCompareError || '',
      comparisonSource: result.comparisonSource || '',
      httpStatus: result.httpStatus || 0,
      durationMs: result.durationMs || 0
    };
  } catch (error) {
    return { ok: false, outputText: '', error: error.message || String(error), durationMs: 0 };
  }
}

export function renderPrompt(template, values = {}) {
  return renderPromptTemplate(template, values);
}

/** 场景一输出可能是 {"processed_text":"..."} 或结构化 schema_v2 JSON，兼容纯文本 */
export function extractProcessedText(raw) {
  const parsed = parseStage1Output(raw, 'auto');
  return parsed.canonicalText || parsed.processedText || '';
}
