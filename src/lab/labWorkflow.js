import { loadModels } from '../configStore.js';
import { selectAnalysisModel } from '../../public/analysisModel.js';
import { loadLabRun, saveLabRun, saveLabProgress } from './labStore.js';
import { normalizeGateSettings } from './gateEvaluation.js';
import { startLabRun } from './labRunner.js';
import { analyzeRun } from './compareAnalysis.js';

/** 整批院内生成结束后自动评测；两阶段独立保存状态，评测失败不要求重跑院内模型。 */
export async function startLabWorkflow(options) {
  const { dataDir } = options;
  const existing = options.runId ? await loadLabRun(dataDir, options.runId) : null;
  const models = await loadModels(dataDir);
  const scenarios = existing || options;
  const pair = [scenarios.scenario1, scenarios.scenario2].map(s => models.find(m => m.id === s?.modelId && m.enabled !== false));
  if (pair.some(m => !m)) throw new Error('场景模型不存在或已停用，请检查提示词方案');
  normalizeGateSettings(existing?.gateSettings || options.gateSettings, pair);

  const autoAnalyze = existing ? existing.autoAnalyze !== false : options.autoAnalyze !== false;
  if (!autoAnalyze) {
    return startLabRun({ ...options, evaluationModel: null, autoAnalyze: false });
  }

  const model = selectAnalysisModel(models, existing?.evaluationModel?.id || options.analysisModelId || '');
  const evaluationModel = { id: model.id, name: model.name };
  const run = await startLabRun({ ...options, evaluationModel, autoAnalyze: true });
  try {
    await analyzeRun({ dataDir, run, modelId: model.id, modelCaller: options.modelCaller });
  } catch (error) {
    run.summary = null;
    run.analysis = { ...run.analysis, status: 'failed', modelId: model.id, modelName: model.name,
      error: error.message || String(error), finishedAt: new Date().toISOString() };
    await saveLabRun(dataDir, run);
    await saveLabProgress(dataDir, run);
  }
  return run;
}
