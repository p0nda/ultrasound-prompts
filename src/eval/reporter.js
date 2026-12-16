import { extractReportParts } from '../lab/reportText.js';
import { exportWorkbook } from '../lab/labWorkbook.js';
import { parseStage1Output } from '../harness/pipeline.js';
import { auditCase, summarizeAudits } from '../validation/clinicalAssertions.js';

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function avg(nums) {
  if (!nums.length) return 0;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

export function auditBaselineCase(result) {
  const s2Raw = String(result?.baselineS2 || '').trim();
  if (!s2Raw) return null;
  const s1Raw = String(result?.baselineS1 || '').trim();
  const s1Parsed = s1Raw
    ? { mode: 'open_text', parseOk: true, strictJson: false, structuredData: null, processedText: s1Raw, canonicalText: s1Raw }
    : null;
  const parts = extractReportParts(s2Raw);
  const stage2Parsed = (parts.findings || parts.conclusion) ? parts : null;
  return auditCase({
    originalVoice: result.originalVoice || '',
    stage1Ok: Boolean(s1Raw),
    stage1Raw: s1Raw,
    stage1Parsed: s1Parsed || parseStage1Output(s1Raw, 'open_text'),
    schemaValidation: null,
    stage2Ok: Boolean(s2Raw) && !/^场景二调用失败/.test(s2Raw),
    stage2Parsed,
    findings: parts.findings || s2Raw,
    conclusion: parts.conclusion || ''
  });
}

export function buildRunReport(runRecord) {
  const results = Array.isArray(runRecord?.results) ? runRecord.results : [];
  const audits = results.map(r => r.clinicalAudit).filter(Boolean);
  const auditSummary = summarizeAudits(audits);

  const s1Ms = results.map(r => Number(r.scenario1DurationMs || 0)).filter(n => n > 0);
  const s2Ms = results.map(r => Number(r.scenario2DurationMs || 0)).filter(n => n > 0);
  const totalMsList = results
    .map(r => Number(r.scenario1DurationMs || 0) + Number(r.scenario2DurationMs || 0))
    .filter(n => n > 0)
    .sort((a, b) => a - b);

  const baselinePairs = results
    .filter(r => String(r.baselineS2 || '').trim() && (!r.round || r.round === 1))
    .map(r => ({ rowNumber: r.rowNumber, idx: r.idx ?? r.rowNumber, audit: auditBaselineCase(r) }))
    .filter(p => p.audit);

  const baselineSummary = baselinePairs.length
    ? summarizeAudits(baselinePairs.map(p => p.audit))
    : null;

  let baselineDelta = null;
  if (baselineSummary) {
    const firstRoundAudits = results.filter(r => !r.round || r.round === 1).map(r => r.clinicalAudit).filter(Boolean);
    const v2Summary = summarizeAudits(firstRoundAudits);
    baselineDelta = {
      v2Summary,
      v1Summary: baselineSummary,
      passRateDeltaPp: Number(((v2Summary.passRate ?? 0) - (baselineSummary.passRate ?? 0)).toFixed(1)),
      emptySlotDeltaCases: v2Summary.emptySlotCases - baselineSummary.emptySlotCases,
      leakDeltaCases: v2Summary.leakCases - baselineSummary.leakCases,
      mutualExclusionDelta: v2Summary.mutualExclusionViolations - baselineSummary.mutualExclusionViolations,
      missingNumbersDelta: v2Summary.missingNumbersCases - baselineSummary.missingNumbersCases
    };
  }

  return {
    meta: {
      runId: runRecord.id || '',
      label: runRecord.promptLabel || runRecord.name || '',
      version: runRecord.version || '',
      mode: runRecord.mode || '',
      harnessId: runRecord.harnessId || '',
      model1: runRecord.model1Name || runRecord.scenario1?.modelName || '',
      model2: runRecord.model2Name || runRecord.scenario2?.modelName || '',
      template: runRecord.templateName || runRecord.scenario2?.templateName || '',
      startedAt: runRecord.startedAt || '',
      finishedAt: runRecord.finishedAt || '',
      status: runRecord.status || 'completed',
      rounds: runRecord.rounds || 1,
      quotaStopped: Boolean(runRecord.quotaStopped)
    },
    latency: {
      avgS1Ms: avg(s1Ms),
      avgS2Ms: avg(s2Ms),
      avgTotalMs: avg(totalMsList),
      p95TotalMs: percentile(totalMsList, 95)
    },
    auditSummary,
    baselineDelta,
    stability: runRecord.stability || null,
    llmSummary: runRecord.summary || null,
    results
  };
}

export function formatMarkdownReport(report) {
  const { meta, latency, auditSummary: s, baselineDelta, stability, llmSummary, results } = report;
  const lines = [];
  lines.push(`# 妇科超声提示词 / Harness 评测报告`);
  lines.push('');
  lines.push(`- **运行标签**: ${meta.label || meta.runId || '-'}`);
  lines.push(`- **提示词版本 / 模式**: ${meta.version || '-'} (${meta.mode || '-'})`);
  lines.push(`- **Harness**: \`${meta.harnessId || '-'}\``);
  lines.push(`- **模型**: S1=${meta.model1 || '-'} / S2=${meta.model2 || '-'}`);
  lines.push(`- **模板**: ${meta.template || '-'}`);
  lines.push(`- **状态**: ${meta.status}${meta.quotaStopped ? '（触发额度保护提前停止）' : ''} | 轮次: ${meta.rounds}`);
  lines.push(`- **平均耗时**: S1 ${latency.avgS1Ms}ms / S2 ${latency.avgS2Ms}ms / 合计 ${latency.avgTotalMs}ms (P95 ${latency.p95TotalMs}ms)`);
  lines.push('');
  lines.push('## 核心指标汇总');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('| --- | --- |');
  lines.push(`| 样本总条数 | ${s.total} |`);
  lines.push(`| 临床断言全通过 | ${s.passed} / ${s.total} (${s.passRate ?? '-'}%) |`);
  lines.push(`| Stage 1 JSON 解析率 | ${s.s1ParseOk} / ${s.total} (${s.s1ParseRate ?? '-'}%)（严格无围栏 ${s.s1StrictJson}） |`);
  if (s.s1SchemaChecked > 0) {
    lines.push(`| Stage 1 Schema 通过率 | ${s.s1SchemaValid} / ${s.s1SchemaChecked} (${s.s1SchemaValidRate}%) |`);
  }
  lines.push(`| Stage 2 JSON 解析率 | ${s.s2ParseOk} / ${s.total} (${s.s2ParseRate ?? '-'}%) |`);
  lines.push(`| 空槽 / 零径病例数 | ${s.emptySlotCases} (${s.emptySlotRate ?? '-'}%) |`);
  lines.push(`| 占位符 / 标题泄漏病例数 | ${s.leakCases} (无泄漏率 ${s.leakFreeRate ?? '-'}%) |`);
  lines.push(`| 结论互斥违规（阳性+正常句同出） | ${s.mutualExclusionViolations} |`);
  lines.push(`| Stage 1→2 数值守恒通过 | ${s.total - s.missingNumbersCases} / ${s.total} (${s.numericFidelityRate ?? '-'}%) |`);
  if (s.endoChecked > 0) {
    lines.push(`| 内膜回声保留率 | ${s.endoPreserved} / ${s.endoChecked} (${s.endoPreservedRate}%) |`);
  }
  if (s.concChecked > 0) {
    lines.push(`| 结论忠实度 | ${s.concFaithful} / ${s.concChecked} (${s.concFaithfulRate}%) |`);
  }

  if (baselineDelta) {
    const v2 = baselineDelta.v2Summary;
    const v1 = baselineDelta.v1Summary;
    lines.push('');
    lines.push('## v2 vs v1 基线对比（基于数据集自带历史输出）');
    lines.push('');
    lines.push('| 对比维度 | v1 基线 | 本次运行 | 变化 |');
    lines.push('| --- | --- | --- | --- |');
    lines.push(`| 临床断言全通过率 | ${v1.passed}/${v1.total} (${v1.passRate}%) | ${v2.passed}/${v2.total} (${v2.passRate}%) | ${baselineDelta.passRateDeltaPp >= 0 ? '+' : ''}${baselineDelta.passRateDeltaPp}pp |`);
    lines.push(`| 空槽 / 零径病例 | ${v1.emptySlotCases} (${v1.emptySlotRate}%) | ${v2.emptySlotCases} (${v2.emptySlotRate}%) | ${baselineDelta.emptySlotDeltaCases >= 0 ? '+' : ''}${baselineDelta.emptySlotDeltaCases} |`);
    lines.push(`| 占位符 / 标题泄漏 | ${v1.leakCases} | ${v2.leakCases} | ${baselineDelta.leakDeltaCases >= 0 ? '+' : ''}${baselineDelta.leakDeltaCases} |`);
    lines.push(`| 结论互斥违规 | ${v1.mutualExclusionViolations} | ${v2.mutualExclusionViolations} | ${baselineDelta.mutualExclusionDelta >= 0 ? '+' : ''}${baselineDelta.mutualExclusionDelta} |`);
    lines.push(`| 数值遗漏病例 | ${v1.missingNumbersCases} | ${v2.missingNumbersCases} | ${baselineDelta.missingNumbersDelta >= 0 ? '+' : ''}${baselineDelta.missingNumbersDelta} |`);
  }

  if (stability) {
    lines.push('');
    lines.push('## 多轮稳定性统计');
    lines.push('');
    lines.push(`- 轮次: ${stability.rounds} | 稳定通过: ${stability.stablePass} | 稳定失败: ${stability.stableFail} | 抖动: ${stability.jitter}`);
  }

  if (llmSummary) {
    lines.push('');
    lines.push('## 模型语义评测摘要');
    lines.push('');
    lines.push(`- 存在问题样例: ${llmSummary.casesWithIssue}/${llmSummary.total} (${llmSummary.issueRate})`);
    lines.push(`- 归因分布: 场景一 ${llmSummary.scopeCount?.['场景一'] || 0} 项 / 场景二 ${llmSummary.scopeCount?.['场景二'] || 0} 项`);
    lines.push(`- 总结: ${llmSummary.conclusionText}`);
  }

  lines.push('');
  lines.push('## 逐例详情');
  lines.push('');
  lines.push('| # | 轮次 | S1 | Schema | S2 | 临床断言 | 耗时(ms) | 检出问题 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    const a = r.clinicalAudit;
    const schemaTxt = r.s1SchemaValid === undefined ? '-' : (r.s1SchemaValid ? '✓' : `✗(${(r.s1SchemaErrors || []).length})`);
    const assertTxt = a ? (a.passed ? 'PASS' : 'FAIL') : '-';
    const issueTxt = (a?.issues || []).map(i => `[${i.code}] ${i.message}`).join('；').replace(/\|/g, '\\|').slice(0, 140) || '无';
    const ms = Number(r.scenario1DurationMs || 0) + Number(r.scenario2DurationMs || 0);
    lines.push(`| ${r.idx ?? r.rowNumber} | ${r.round ?? 1} | ${r.scenario1Status} | ${schemaTxt} | ${r.scenario2Status} | ${assertTxt} | ${ms} | ${issueTxt} |`);
  }

  return `${lines.join('\n')}\n`;
}

export function buildComparisonReport(runA, runB) {
  const repA = buildRunReport(runA);
  const repB = buildRunReport(runB);
  const mapA = new Map(repA.results.map(r => [r.idx ?? r.rowNumber, r]));
  const mapB = new Map(repB.results.map(r => [r.idx ?? r.rowNumber, r]));

  const improved = [];
  const regressed = [];
  for (const [id, b] of mapB.entries()) {
    const a = mapA.get(id);
    if (!a) continue;
    const pa = Boolean(a.clinicalAudit?.passed);
    const pb = Boolean(b.clinicalAudit?.passed);
    if (!pa && pb) improved.push(id);
    else if (pa && !pb) regressed.push(id);
  }

  return {
    a: repA,
    b: repB,
    delta: {
      passRatePp: Number(((repB.auditSummary.passRate ?? 0) - (repA.auditSummary.passRate ?? 0)).toFixed(1)),
      schemaRatePp: (repA.auditSummary.s1SchemaValidRate != null && repB.auditSummary.s1SchemaValidRate != null)
        ? Number((repB.auditSummary.s1SchemaValidRate - repA.auditSummary.s1SchemaValidRate).toFixed(1))
        : null,
      emptySlotCases: repB.auditSummary.emptySlotCases - repA.auditSummary.emptySlotCases,
      leakCases: repB.auditSummary.leakCases - repA.auditSummary.leakCases,
      missingNumbersCases: repB.auditSummary.missingNumbersCases - repA.auditSummary.missingNumbersCases,
      avgTotalMs: repB.latency.avgTotalMs - repA.latency.avgTotalMs
    },
    improved,
    regressed
  };
}

export function formatComparisonMarkdown(cmp) {
  const { a, b, delta, improved, regressed } = cmp;
  const lines = [
    '# 运行结果对比报告',
    '',
    `- **基线 (A)**: ${a.meta.label || a.meta.runId} (harness=${a.meta.harnessId}, model=${a.meta.model1})`,
    `- **候选 (B)**: ${b.meta.label || b.meta.runId} (harness=${b.meta.harnessId}, model=${b.meta.model1})`,
    '',
    '| 指标 | A | B | 变化 |',
    '| --- | --- | --- | --- |',
    `| 临床断言通过率 | ${a.auditSummary.passed}/${a.auditSummary.total} (${a.auditSummary.passRate}%) | ${b.auditSummary.passed}/${b.auditSummary.total} (${b.auditSummary.passRate}%) | ${delta.passRatePp >= 0 ? '+' : ''}${delta.passRatePp}pp |`,
    `| Schema 通过率 | ${a.auditSummary.s1SchemaValidRate ?? '-'}% | ${b.auditSummary.s1SchemaValidRate ?? '-'}% | ${delta.schemaRatePp == null ? '-' : `${delta.schemaRatePp >= 0 ? '+' : ''}${delta.schemaRatePp}pp`} |`,
    `| 空槽病例数 | ${a.auditSummary.emptySlotCases} | ${b.auditSummary.emptySlotCases} | ${delta.emptySlotCases >= 0 ? '+' : ''}${delta.emptySlotCases} |`,
    `| 泄漏病例数 | ${a.auditSummary.leakCases} | ${b.auditSummary.leakCases} | ${delta.leakCases >= 0 ? '+' : ''}${delta.leakCases} |`,
    `| 数值遗漏病例数 | ${a.auditSummary.missingNumbersCases} | ${b.auditSummary.missingNumbersCases} | ${delta.missingNumbersDelta ?? (delta.missingNumbersCases >= 0 ? '+' : '') + delta.missingNumbersCases} |`,
    `| 平均端到端耗时 | ${a.latency.avgTotalMs}ms | ${b.latency.avgTotalMs}ms | ${delta.avgTotalMs >= 0 ? '+' : ''}${delta.avgTotalMs}ms |`,
    '',
    `- **修复 / 改善病例**: ${improved.length ? improved.join(', ') : '无'}`,
    `- **回归 / 变差病例**: ${regressed.length ? regressed.join(', ') : '无'}`
  ];
  return `${lines.join('\n')}\n`;
}

export function exportEvalWorkbook(report) {
  const { meta, latency, auditSummary: s, baselineDelta, results } = report;
  const summaryHeaders = ['指标', '数值'];
  const summaryRows = [
    ['运行标签', meta.label || meta.runId || '-'],
    ['版本 / 模式', `${meta.version || '-'} (${meta.mode || '-'})`],
    ['Harness', meta.harnessId || '-'],
    ['模型 (S1 / S2)', `${meta.model1} / ${meta.model2}`],
    ['模板', meta.template || '-'],
    ['状态', meta.status],
    ['样例数', s.total],
    ['临床断言通过率', `${s.passed}/${s.total} (${s.passRate ?? '-'}%)`],
    ['Stage 1 JSON 解析率', `${s.s1ParseOk}/${s.total} (${s.s1ParseRate ?? '-'}%)`],
    ['Stage 1 Schema 通过率', s.s1SchemaChecked ? `${s.s1SchemaValid}/${s.s1SchemaChecked} (${s.s1SchemaValidRate}%)` : '不适用'],
    ['空槽 / 零径病例数', `${s.emptySlotCases} (${s.emptySlotRate ?? '-'}%)`],
    ['占位符 / 标题泄漏病例数', `${s.leakCases}`],
    ['结论互斥违规数', `${s.mutualExclusionViolations}`],
    ['数值守恒通过率', `${s.total - s.missingNumbersCases}/${s.total} (${s.numericFidelityRate ?? '-'}%)`],
    ['平均耗时 (ms)', `S1=${latency.avgS1Ms}, S2=${latency.avgS2Ms}, 合计=${latency.avgTotalMs}, P95=${latency.p95TotalMs}`]
  ];

  const detailHeaders = [
    '序号', '轮次', '原始语音文本', 'Stage 1 输出', 'Schema校验',
    'Stage 2 可读报告', '正式报告', '临床断言', '问题明细', '耗时(ms)'
  ];
  const detailRows = results.map(r => {
    const a = r.clinicalAudit;
    const schemaTxt = r.s1SchemaValid === undefined ? '-' : (r.s1SchemaValid ? '通过' : `失败: ${(r.s1SchemaErrors || []).slice(0, 3).map(e => `${e.path}:${e.message}`).join('；')}`);
    const issueTxt = (a?.issues || []).map(i => `[${i.severity}] ${i.code}: ${i.message}`).join('\n') || '无';
    return [
      r.idx ?? r.rowNumber,
      r.round ?? 1,
      r.originalVoice || '',
      r.scenario1ProcessedText || r.scenario1Output || '',
      schemaTxt,
      r.scenario2ReportText || [r.scenario2Findings, r.scenario2Conclusion].filter(Boolean).join('\n\n'),
      r.finalReport || '',
      a ? (a.passed ? 'PASS' : 'FAIL') : '-',
      issueTxt,
      Number(r.scenario1DurationMs || 0) + Number(r.scenario2DurationMs || 0)
    ];
  });

  const issueHeaders = ['序号', '阶段/代码', '级别', '说明'];
  const issueRows = [];
  for (const r of results) {
    for (const i of (r.clinicalAudit?.issues || [])) {
      issueRows.push([r.idx ?? r.rowNumber, i.code, i.severity, i.message]);
    }
  }

  const sheets = [
    { name: '总览指标', headers: summaryHeaders, rows: summaryRows },
    { name: '逐例明细', headers: detailHeaders, rows: detailRows },
    { name: '断言问题明细', headers: issueHeaders, rows: issueRows }
  ];

  if (baselineDelta) {
    const v1 = baselineDelta.v1Summary;
    const v2 = baselineDelta.v2Summary;
    sheets.push({
      name: 'v2_vs_v1对比',
      headers: ['指标', 'v1 基线', '本次运行', '差值'],
      rows: [
        ['临床断言全通过率', `${v1.passed}/${v1.total} (${v1.passRate}%)`, `${v2.passed}/${v2.total} (${v2.passRate}%)`, `${baselineDelta.passRateDeltaPp >= 0 ? '+' : ''}${baselineDelta.passRateDeltaPp}pp`],
        ['空槽病例数', v1.emptySlotCases, v2.emptySlotCases, baselineDelta.emptySlotDeltaCases],
        ['泄漏病例数', v1.leakCases, v2.leakCases, baselineDelta.leakDeltaCases],
        ['结论互斥违规', v1.mutualExclusionViolations, v2.mutualExclusionViolations, baselineDelta.mutualExclusionDelta],
        ['数值遗漏病例', v1.missingNumbersCases, v2.missingNumbersCases, baselineDelta.missingNumbersDelta]
      ]
    });
  }

  return exportWorkbook(sheets);
}
