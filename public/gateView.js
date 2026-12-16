const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function reportDisplay(raw) {
  try {
    const value = String(raw || '').trim();
    const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    const report = JSON.parse(fence ? fence[1] : value);
    const findings = report?.findingsText ?? report?.findings;
    const conclusion = report?.conclusionText ?? report?.conclusion;
    if (typeof findings === 'string') return `检查所见：${findings}\n检查意见：${conclusion ?? ''}`;
  } catch { /* 非 JSON 历史记录按原文展示，避免丢失信息。 */ }
  return raw || '';
}

export function needsGateReview(item) {
  const e = item.gateEvaluation;
  return !!e && (e.status !== '可用' || e.localFlagged || e.gateFlagged || e.improvement?.verdict !== '无明显变化');
}

/** 门禁效果分析的结论徽章：有改进 / 无明显变化 / 变差 / 无法判断 */
function verdictBadge(improvement) {
  const verdict = improvement?.verdict || '未评测';
  const cls = improvement?.status !== 'completed' ? 'badge muted'
    : verdict === '有改进' ? 'badge'
      : verdict === '变差' ? 'badge high'
        : verdict === '无明显变化' ? 'badge warn' : 'badge muted';
  return `<span class="${cls}">${escape(verdict)}</span>`;
}

/**
 * 「门禁效果分析」列：由分析模型（问题分析模型）对同一次请求的门禁前后报告做效果评价。
 * 未评测/评测失败时回退展示门禁自身状态与原因，保证这一列永远有信息。
 */
function renderGateAnalysis(e) {
  const improvement = e.improvement || {};
  const parts = [`<div class="cell-title">${verdictBadge(improvement)}${improvement.modelName
    ? ` <span class="muted-cell">${escape(improvement.modelName)}</span>` : ''}</div>`];
  parts.push(`<div class="muted-cell">门禁状态：${escape(e.status || '未返回')}${e.reportCompare
    ? ` · 服务标记${e.reportCompare.changed ? '已改写' : '未改写'}` : ''}</div>`);
  if (improvement.status === 'completed' && e.status && e.status !== '可用' && e.reason) {
    parts.push(`<div class="muted-cell">门禁说明：${escape(e.reason)}</div>`);
  }
  parts.push(`<div class="v">${escape(improvement.reason || e.reason || '等待分析模型评测')}</div>`);
  if (improvement.status === 'completed') {
    if (improvement.changes?.length) {
      parts.push(`<ul class="issue-list">${improvement.changes.map(change =>
        `<li>${change.effect === '变差' ? '<strong>变差</strong>｜' : ''}修改前：${escape(change.before)}<br>修改后：${escape(change.after)}<br>效果依据：${escape(change.assessment)}</li>`).join('')}</ul>`);
    } else {
      parts.push('<div class="muted-cell">没有实质性差异</div>');
    }
    if (improvement.cosmetic) {
      parts.push(`<div class="muted-cell">仅格式 / 同义调整（不计入改动）：${escape(improvement.cosmetic)}</div>`);
    }
    parts.push(`<div class="v">残留问题：${escape((improvement.remainingIssues || []).join('；') || '未发现')}`
      + `<br>新增问题：${escape((improvement.newIssues || []).join('；') || '未发现')}</div>`);
  }
  return parts.join('');
}

/** 门禁前/门禁后报告：优先取 reportCompare 两端，旧记录回退 pipeline 提取的原稿。 */
function renderGateReports(e) {
  const before = e.reportCompare ? JSON.stringify(e.reportCompare.draft) : e.beforeReportText;
  const after = e.reportCompare ? JSON.stringify(e.reportCompare.final) : e.reportText;
  const beforeText = reportDisplay(before) || '未记录，无法进行前后对比';
  const afterText = reportDisplay(after) || '未记录';
  return {
    before: `<div class="compare-cell">${escape(beforeText)}</div>`,
    after: `<div class="compare-cell">${escape(afterText)}</div>`
  };
}

/** 一条样例 = 表格一行；只保留用户要求的 6 列。 */
export function renderGateRow(item) {
  const e = item.gateEvaluation;
  if (!e) return '';
  const reports = renderGateReports(e);
  return `<tr>
    <td><div class="muted-cell">第 ${escape(item.rowNumber)} 行</div><div class="compare-cell">${escape(item.originalVoice)}</div></td>
    <td><div class="compare-cell">${escape(e.processedText)}</div></td>
    <td><div class="compare-cell">${escape(item.finalReport)}</div></td>
    <td>${reports.before}</td>
    <td>${reports.after}</td>
    <td>${renderGateAnalysis(e)}</td>
  </tr>`;
}

/** 门禁效果评价的三档结论；其余（未评测/失败/结构不合法）统一归入「无法判断」。 */
export const GATE_VERDICTS = ['有改进', '无明显变化', '变差'];

export function gateVerdictOf(item) {
  const improvement = item?.gateEvaluation?.improvement;
  return improvement?.status === 'completed' && GATE_VERDICTS.includes(improvement.verdict)
    ? improvement.verdict
    : '无法判断';
}

export function summarizeGateVerdicts(results = []) {
  const counts = { 有改进: 0, 无明显变化: 0, 变差: 0, 无法判断: 0 };
  for (const item of results) counts[gateVerdictOf(item)] += 1;
  return counts;
}

/** 统计条目 = 筛选按钮：点一下只看这一类。历史详情里退化为纯文字。 */
function renderGateFilter(counts, total, active, interactive) {
  const entries = [
    ['all', '全部', total],
    ['有改进', '有改进', counts['有改进']],
    ['无明显变化', '无明显变化', counts['无明显变化']],
    ['变差', '变差', counts['变差']],
    ['无法判断', '无法判断或未完成', counts['无法判断']]
  ];
  if (!interactive) {
    return `<p>${entries.slice(1).map(([, label, count]) => `${label} ${count}`).join(' · ')}</p>`;
  }
  return `<div class="gate-filter">
    <span class="muted-cell">按门禁效果筛选</span>
    ${entries.map(([value, label, count]) => `<button type="button" class="scope-btn${active === value ? ' on' : ''}" data-gate-verdict="${value}">${label} ${count}</button>`).join('')}
  </div>`;
}

/**
 * 门禁前后对比面板。
 * @param run            测试记录
 * @param onlyIssues     「只看有问题」开关
 * @param verdictFilter  'all' | '有改进' | '无明显变化' | '变差' | '无法判断'
 * @param interactive    是否渲染可点的筛选按钮（历史详情抽屉里传 false）
 */
export function renderGatePanel(run, onlyIssues = false, verdictFilter = 'all', interactive = true) {
  if (!run.gateSettings?.enabled) return '<p class="muted-cell">本次未进行门禁评测。</p>';
  const s = run.gateSummary || {};
  const all = run.results || [];
  const counts = summarizeGateVerdicts(all);
  // 判定降级按结果实时统计（老记录的 gateSummary 里没有这个数，重新分析改判后也能立刻显示）
  const degraded = all.filter(item => item.gateEvaluation?.status === '门禁判定降级').length;
  const available = `门禁返回可用 ${s.available || 0} / ${s.total || all.length}`
    + `${degraded ? ` · 判定降级 ${degraded}` : ''} · 调用失败 ${s.callFailed || 0}`;
  const modelName = run.analysis?.modelName || '';
  const rows = all.filter(item => (verdictFilter === 'all' || gateVerdictOf(item) === verdictFilter)
    && (!onlyIssues || needsGateReview(item)));
  const emptyText = verdictFilter === 'all'
    ? '暂无符合条件的门禁结果。'
    : `没有「${escape(verdictFilter)}」的样例。`;
  return `<section class="detail-section"><h3>门禁前后效果对比</h3>
    <p class="muted-cell">门禁前后取自同一次请求，「门禁效果分析」由问题分析模型${modelName ? `（${escape(modelName)}）` : ''}结合原始口述、清洗口述、模板与院内参考报告，对门禁前后报告做效果评价；缺失报告或评测失败不计为改善。服务地址：${escape(run.gateSettings.baseUrl)}</p>
    ${renderGateFilter(counts, all.length, verdictFilter, interactive)}
    <p class="muted-cell">${available}${interactive ? ` · 当前展示 ${rows.length} / ${all.length} 条${verdictFilter === 'all' ? '' : `（已筛选：${escape(verdictFilter)}）`}` : ''}</p>
    <div class="table-wrap tall"><table id="gateCompareTable">
      <thead><tr>
        <th>原始口述</th><th>清洗后口述</th><th>院内参考报告</th><th>门禁前报告</th><th>门禁后报告</th><th>门禁效果分析</th>
      </tr></thead>
      <tbody>${rows.map(renderGateRow).join('')}</tbody>
    </table></div>
    ${rows.length ? '' : `<p class="empty-text">${emptyText}</p>`}
  </section>`;
}
