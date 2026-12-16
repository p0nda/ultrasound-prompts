import { resolveCopilotUrl } from '../modelClient.js';

function validReportText(raw) {
  const value = String(raw || '').trim();
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  try {
    const report = JSON.parse(fence ? fence[1].trim() : value);
    if (!report || typeof report !== 'object' || Array.isArray(report)) return false;
    const findings = Object.hasOwn(report, 'findingsText') ? report.findingsText : report.findings;
    const conclusion = Object.hasOwn(report, 'conclusionText') ? report.conclusionText : report.conclusion;
    return typeof findings === 'string' && !!findings.trim()
      && (conclusion === undefined || typeof conclusion === 'string');
  } catch {
    return false; // 调用方明确展示“报告格式无效”，不参与有效对照。
  }
}

export function normalizeGateSettings(input, models = []) {
  if (!input?.enabled) return { enabled: false };
  const baseUrl = String(input.baseUrl || '').trim();
  let url;
  try { url = new URL(baseUrl); } catch { throw new Error('门禁服务地址无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('门禁地址须为 HTTP(S) 服务地址，不得包含凭证、查询参数或片段');
  }
  const systemSourceNo = String(input.systemSourceNo || 'UIS').trim();
  if (!systemSourceNo) throw new Error('门禁 systemSourceNo 不能为空');
  for (const model of models) {
    if (model.adapter !== 'copilot') throw new Error('门禁对照的两个场景须选择院内 Copilot 模型');
    if (!String(model.hospitalSOID || '').trim()) throw new Error('门禁对照需要模型配置中的 hospitalSOID');
    if (resolveCopilotUrl(model.baseUrl) === resolveCopilotUrl(baseUrl)) {
      throw new Error('院内直连模型地址不能与门禁代理地址相同');
    }
  }
  if (models.length === 2 && models[0].hospitalSOID !== models[1].hospitalSOID) {
    throw new Error('两个场景的 hospitalSOID 必须相同，才能关联门禁事实来源');
  }
  return { enabled: true, baseUrl, systemSourceNo };
}

/** 第三步模型评委没返回可识别结果时的说明文案（判定降级，不是门禁不可用）。 */
export function degradedGateReason(gate) {
  const rule = gate?.verdict
    ? `规则判定 ${gate.verdict}${Number.isFinite(gate.score) ? `（${gate.score} 分）` : ''}`
    : '规则判定已给出';
  return `模型评委未返回可识别结果（${gate?.judge?.errorCode}），${rule}；门禁前/后报告仍可用于独立评价`;
}

/**
 * 旧记录兼容：模型评委失败曾被笼统标成「门禁不可用 / 服务未完成门禁判定」。
 * 这些记录里存了完整的 gate 对象，重新分析时按它改判为「门禁判定降级」，不用重跑批量测试。
 */
export function renameDegradedGateStatus(evaluation) {
  const gate = evaluation?.gate;
  if (!gate || evaluation.status !== '门禁不可用') return false;
  if (gate.available === false || gate.verdict === 'UNKNOWN' || !gate.judge?.errorCode
    || !['PASS', 'WARN', 'FAIL'].includes(gate.verdict)) return false;
  evaluation.status = '门禁判定降级';
  evaluation.reason = degradedGateReason(gate);
  return true;
}

/**
 * 前后报告是否具备独立评价的条件：只看报告本身，不管门禁判定是否完整。
 * 供「门禁效果分析」用——门禁的模型评委失败（judge.errorCode）不该拖累我们自己的评价；
 * 旧记录没有 reportsUsable 字段，也能靠这个函数补判。
 */
export function hasUsableReportPair(evaluation) {
  return !!evaluation && !evaluation.reportCompareError
    && validReportText(evaluation.beforeReportText) && validReportText(evaluation.reportText);
}

// 只比较样例层面的“是否提示问题”，不把规则候选当作人工真值。
export function evaluateGateResult(result, context) {
  const gate = result.reportGate;
  const beforeReportText = result.reportCompare ? JSON.stringify(result.reportCompare.draft) : result.beforeReportText || '';
  const reportText = result.reportCompare ? JSON.stringify(result.reportCompare.final) : result.scenario2Output;
  let status = '可用';
  let reason = '';
  if (result.scenario2Status !== '成功') {
    status = '报告调用失败'; reason = result.scenario2Error;
  } else if (!validReportText(result.scenario2Output)) {
    status = '报告格式无效'; reason = '报告无法解析、所见为空或所见/结论字段不是文本';
  } else if (result.scenario1Status !== '成功') {
    status = '语音调用失败'; reason = result.scenario1Error;
  } else if (!gate || typeof gate !== 'object' || Array.isArray(gate)) {
    status = '门禁不可用'; reason = '响应缺少有效 gate';
  } else if (gate.available === false || gate.verdict === 'UNKNOWN') {
    status = '门禁不可用'; reason = String(gate.reason || '服务未完成门禁判定');
  } else if (gate.judge?.errorCode) {
    // 门禁服务本身可用、规则判定也给了，只是第三步「模型评委」没返回可识别结果。
    // 不能笼统写成「服务未完成门禁判定」——那会让人以为门禁整个没工作（报告其实已正常返回）。
    status = '门禁判定降级';
    reason = degradedGateReason(gate);
  } else if ((gate.stage !== undefined && gate.stage !== 'REPORT_CHECK') || !['PASS', 'WARN', 'FAIL'].includes(gate.verdict)) {
    status = '门禁不可用'; reason = '门禁阶段或判定值不符合报告检查协议';
  }
  if (result.reportCompareError) {
    status = '门禁对照无效'; reason = result.reportCompareError;
  }
  const issues = result.issues.filter(item => item.scope === '场景二');
  const localAssessed = !['pending', 'failed'].includes(result.issuesSource);
  const localFlagged = localAssessed ? issues.length > 0 : null;
  const gateFlagged = gate?.verdict === 'WARN' || gate?.verdict === 'FAIL';
  // 前后报告是否具备独立评价的条件：只看报告本身，不管门禁判定是否完整。
  // 门禁的模型评委失败（judge.errorCode）不该拖累我们自己的「门禁效果分析」。
  const reportsUsable = validReportText(beforeReportText) && validReportText(reportText);
  const comparison = status !== '可用' ? '不参与对照'
    : !localAssessed ? '未进行本地规则评测'
    : localFlagged ? (gateFlagged ? '双方均提示问题（待复核）' : '疑似漏检（待复核）')
      : gateFlagged ? '门禁额外提示（待复核）' : '双方均未检出（不代表无问题）';
  return {
    ...context, status, reason, comparison, localFlagged, gateFlagged, localAssessed,
    processedText: result.scenario1ProcessedText, speechStatus: result.scenario1Status,
    speechError: result.scenario1Error, speechGate: result.speechGate ?? null,
    reportText, reportStatus: result.scenario2Status,
    reportError: result.scenario2Error, reportHttpStatus: result.reportHttpStatus,
    speechDurationMs: result.scenario1DurationMs, reportDurationMs: result.scenario2DurationMs,
    gate: gate ?? null, localIssues: issues,
    beforeReportText,
    reportCompare: result.reportCompare ?? null,
    comparisonSource: result.comparisonSource || '',
    pairAvailable: reportsUsable && status === '可用',
    // 供「门禁效果分析」用：门禁判定降级时也要能评前后报告
    reportsUsable,
    upstreamIssues: result.issues.filter(item => item.scope === '场景一')
  };
}

export function summarizeGateResults(results) {
  const items = results.map(item => item.gateEvaluation).filter(Boolean);
  const summary = { total: items.length, available: 0, compared: 0, unavailable: 0, callFailed: 0,
    invalidReport: 0, degraded: 0, bothFlagged: 0, bothClear: 0, suspectedMisses: 0, extraAlerts: 0 };
  for (const item of items) {
    if (item.status.includes('调用失败')) summary.callFailed += 1;
    else if (item.status === '报告格式无效') summary.invalidReport += 1;
    else if (item.status === '门禁判定降级') summary.degraded += 1;
    else if (item.status !== '可用') summary.unavailable += 1;
    else {
      summary.available += 1;
      if (item.localAssessed === false) continue;
      summary.compared += 1;
      if (item.localFlagged && item.gateFlagged) summary.bothFlagged += 1;
      else if (item.localFlagged) summary.suspectedMisses += 1;
      else if (item.gateFlagged) summary.extraAlerts += 1;
      else summary.bothClear += 1;
    }
  }
  summary.agreementRate = summary.compared
    ? Math.round(100 * (summary.bothFlagged + summary.bothClear) / summary.compared) : null;
  return summary;
}
