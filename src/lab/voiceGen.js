import { callModel } from '../modelClient.js';
import { loadModels } from '../configStore.js';
import { getReportBatch, newId, saveVoiceBatch } from './labStore.js';

/**
 * 口述反向生成引擎：
 * 从历史报告批次出发，逐条把「最终报告」渲染进提示词，调用模型生成
 * "语音转写风格"的口述文本，落盘为口述样例批次。
 */
export async function generateVoiceCases({
  dataDir,
  reportBatchId,
  modelId,
  templateId = '',
  templateName = '',
  promptTemplate,
  concurrency = 3,
  voiceBatchId = '',
  name = '',
  modelCaller = callModel,
  maxCases = 0,
  keepCases = [],
  onProgress = null
}) {
  const reportBatch = await getReportBatch(dataDir, reportBatchId);
  if (!reportBatch) throw new Error('未找到历史报告批次');
  const models = await loadModels(dataDir);
  const model = models.find(item => item.id === modelId);
  if (!model) throw new Error('未找到所选模型，请先在模型配置中新增');
  if (!String(promptTemplate || '').includes('{finalReport}')) {
    throw new Error('口述生成提示词必须包含 {finalReport} 占位符');
  }

  const reports = (reportBatch.reports || []).filter(item => String(item.reportText || '').trim());
  const targets = maxCases > 0 ? reports.slice(0, maxCases) : reports;
  if (!targets.length) throw new Error('该批次没有可用的报告内容');

  // 「重跑失败项」：保留上一轮已成功的样例，只补跑失败 / 缺失的报告
  const kept = (Array.isArray(keepCases) ? keepCases : [])
    .filter(item => item?.status === '成功' && String(item?.voiceText || '').trim());

  const batch = {
    id: voiceBatchId || newId('voice'),
    name: name || `口述样例 ${new Date().toLocaleString('zh-CN')}`,
    reportBatchId: reportBatch.id,
    reportBatchName: reportBatch.name,
    modelId: model.id,
    modelName: model.name,
    templateId,
    templateName,
    promptTemplate,
    createdAt: new Date().toISOString(),
    cases: kept.slice()
  };

  const persist = () => saveVoiceBatch(dataDir, batch);
  await persist();

  // 断点续跑：跳过已生成的报告
  const doneSet = new Set((batch.cases || []).map(item => String(item.sourceRow)));
  const pending = targets.filter(item => !doneSet.has(String(item.rowNumber)));

  try {
    let index = 0;
    const size = Math.max(1, concurrency);
    while (index < pending.length) {
      const slice = pending.slice(index, index + size);
      const results = await Promise.all(slice.map(report => generateOne(report, { model, promptTemplate, modelCaller })));
      batch.cases.push(...results);
      index += size;
      if (onProgress) onProgress({ total: targets.length, done: batch.cases.length });
      await persist();
    }
    await persist();
    return batch;
  } catch (error) {
    await persist();
    throw error;
  }
}

async function generateOne(report, { model, promptTemplate, modelCaller }) {
  const prompt = renderPrompt(promptTemplate, { finalReport: report.reportText });
  const callResult = await modelCaller(model, prompt, { maxTokens: model.maxTokens });
  const voiceText = cleanupVoice(callResult.outputText || '');
  return {
    id: newId('case'),
    sourceRow: report.rowNumber,
    finalReport: report.reportText,
    voiceText,
    status: callResult.ok && voiceText ? '成功' : '失败',
    durationMs: callResult.durationMs || 0,
    error: callResult.ok ? (voiceText ? '' : '模型返回为空') : (callResult.error || '调用失败'),
    extra: report.extra || {}
  };
}

export function renderPrompt(template, values = {}) {
  return String(template || '').replace(/\{(\w+)\}/g, (match, key) => {
    if (Object.hasOwn(values, key)) return String(values[key] ?? '');
    return match;
  });
}

function cleanupVoice(text) {
  let value = String(text || '').trim();
  // 去掉可能的代码块围栏或 JSON 包装
  const fence = value.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
  if (fence) value = fence[1].trim();
  // 去掉首尾引号
  value = value.replace(/^["“”'']+|["“”'']+$/g, '').trim();
  // 简单的 JSON 包装兼容 {"processed_text": "..."} 之类
  if (/^\s*\{[\s\S]*\}\s*$/.test(value)) {
    try {
      const parsed = JSON.parse(value);
      const candidate = parsed.voiceText || parsed.processed_text || parsed.text || parsed.content;
      if (typeof candidate === 'string' && candidate.trim()) value = candidate.trim();
    } catch {
      // 忽略
    }
  }
  return value;
}
