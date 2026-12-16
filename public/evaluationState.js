// 页面、接口汇总和 Excel 导出共用口径，历史规则统计不会混入模型评测。
export function getModelSummary(run) {
  const total = run?.caseCount ?? run?.results?.length ?? run?.summary?.total;
  return run?.status === 'completed' && run?.analysis?.status === 'completed'
    && run.analysis.analyzedCases === total && total > 0 && run.summary?.source === 'model'
    ? run.summary : null;
}

export function evaluationLabel(run) {
  const generation = run?.gateSettings?.enabled ? '门禁生成与质控' : '院内生成';
  if (run?.status === 'running') return `${generation}中`;
  if (run?.status === 'interrupted') return `${generation}已中断`;
  if (run?.status === 'failed') return `${generation}失败`;
  if (getModelSummary(run)) return '评测完成';
  // 跑批时关掉了自动评测：不是失败，只是没评（可随时在对比分析页补评）
  if (run?.autoAnalyze === false && (run.analysis?.status || 'pending') === 'pending') return '未评测（已关闭）';
  const labels = { pending: '待评测', running: '评测中', partial: '部分评测失败', failed: '评测失败', interrupted: '评测已中断' };
  return labels[run?.analysis?.status] || (run?.evaluationPolicy === 'model-only' ? '待评测' : '历史记录待重新评测');
}

export function modelIssues(item) {
  return item?.issuesSource === 'model' ? item.issues || [] : [];
}

export function caseEvaluationLabel(item) {
  if (item?.issuesSource === 'model') return modelIssues(item).length ? '有问题' : '通过';
  if (item?.issuesSource === 'failed') return '评测失败';
  if (item?.issuesSource === 'pending') return '待评测';
  return '历史规则待重新评测';
}
