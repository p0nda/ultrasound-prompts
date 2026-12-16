// 评测默认模型选择：显式指定优先 -> isDefaultJudge -> deepseek (网关或官方) -> 任意可用非 copilot 模型。
export function selectAnalysisModel(models, modelId = '') {
  const enabled = (models || []).filter(model => model.enabled !== false);
  if (modelId) {
    const chosen = enabled.find(model => model.id === modelId);
    if (!chosen) throw new Error('所选分析模型不存在或已停用');
    return chosen;
  }
  const nonCopilot = enabled.filter(model => model.adapter !== 'copilot');
  const flagged = nonCopilot.find(model => model.isDefaultJudge === true);
  if (flagged) return flagged;

  const deepseekModel = nonCopilot.find(model => {
    try {
      const host = new URL(model.baseUrl).hostname;
      return host === 'api.deepseek.com'
        || (host.includes('wincode.winning.com.cn') && /deepseek/i.test(String(model.model || model.name || '')));
    } catch {
      return false;
    }
  });
  if (deepseekModel) return deepseekModel;

  const fallback = nonCopilot.find(model => ['openai', 'codebuddy'].includes(model.adapter || 'openai'));
  if (fallback) return fallback;

  throw new Error('请先配置并启用至少一个 OpenAI/CodeBuddy 评测模型，或明确选择其他分析模型');
}
