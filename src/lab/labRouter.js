import path from 'node:path';
import crypto from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readJsonFile, writeJsonFile } from '../jsonFile.js';
import { composeTemplateContent, ensureDefaultHospitalTemplate, loadHospitalTemplates, parseDttTemplate } from '../promptLab.js';
import { exportWorkbook, listWorksheets, parseWorkbookGeneric } from './labWorkbook.js';
import { decorateRunResults, scenario2ReportText } from './reportText.js';
import {
  deleteDirectBatch,
  deleteLabRun,
  deleteReportBatch,
  deleteVoiceBatch,
  deleteVoiceTemplate,
  directBatchSummary,
  getDirectBatch,
  getLabCaseBatch,
  getReportBatch,
  getVoiceBatch,
  listDirectBatches,
  listLabRuns,
  listReportBatches,
  listVoiceBatches,
  listVoiceTemplates,
  loadLabProgress,
  loadLabRun,
  loadComparePrompts,
  loadScenarios,
  loadVoiceRules,
  saveComparePrompts,
  saveDirectBatch,
  saveLabRun,
  saveLabProgress,
  saveReportBatch,
  saveScenarios,
  saveVoiceBatch,
  saveVoiceRules,
  saveVoiceTemplate,
  voiceBatchSummary
} from './labStore.js';
import {
  compareImportSummary,
  deleteCompareImport,
  getCompareImport,
  isCompareImportCaseUsable,
  listCompareImports,
  saveCompareImport
} from './labStore.js';
import { generateVoiceCases } from './voiceGen.js';
import { startLabWorkflow } from './labWorkflow.js';
import { listPromptSchemes, savePromptScheme } from './promptSchemes.js';
import { getModelSummary, evaluationLabel, caseEvaluationLabel, modelIssues } from '../../public/evaluationState.js';
import { selectAnalysisModel } from '../../public/analysisModel.js';
import { analyzeRun } from './compareAnalysis.js';
import { analyzeImportBatch, DEFAULT_IMPORT_BATCH_SIZE, DEFAULT_IMPORT_ROUNDS, MAX_IMPORT_ROUNDS, dropNonDifferences, pickImportModel } from './importedCompare.js';
import { buildReportDiff } from './reportDiff.js';
import { DEFAULT_IMPORT_COMPARE_PROMPT } from './comparePrompts.js';
import { loadModels } from '../configStore.js';
import { generatePromptAdvice } from './promptAdvice.js';
import { validateRepository } from '../validation/manifestCheck.js';
import { listHarnesses } from '../harness/registry.js';
import { runSingleCase } from '../harness/pipeline.js';
import { loadManifest, loadPromptBundle } from '../eval/promptLoader.js';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const activeVoiceTasks = new Set();
const activeRuns = new Set();
const activeAnalyses = new Set();
/** 正在分析的「对比分析·导入记录」批次，防止同批次重复提交 */
const activeImportAnalyses = new Set();
/** 已被要求停止的导入记录；analyzeImportBatch 每处理完一批检查一次 */
const importAnalysisCancel = new Set();

/**
 * 判断这份导入记录是否真的还在跑。
 *
 * 不能只看内存里的 activeImportAnalyses：服务重启后这个 Set 会清空，
 * 但磁盘上的 analysis.status 可能还停在 running，界面会一直转圈、任务也删不掉。
 * 所以两个条件都要满足：内存里有活动任务 且 磁盘状态确实是 running。
 *
 * 注意：点了「停止」之后不能立刻返回 false —— 当前这一例还在跑，
 * 要等 analyzeImportBatch 真正收手（status 变 cancelled）才算结束，
 * 否则页面会停在"已停止"，而实际结果还在继续写入。
 */
function isImportBatchRunning(batch, id) {
  if (!activeImportAnalyses.has(id)) return false;
  return batch?.analysis?.status === 'running';
}

/**
 * 磁盘写着 running、内存里却没有活动任务 = 服务重启或进程被杀留下的残局。
 * 必须单独标出来：前端原先只按 analyzing 判断，一重启就把它当成「正常结束」，
 * 于是显示「分析完成：15 例」，让人以为这份记录只有 15 例、剩下的被吞了。
 */
function isImportBatchOrphaned(batch, id) {
  return !activeImportAnalyses.has(id) && batch?.analysis?.status === 'running';
}

function tmpFile(dataDir, token) {
  return path.join(dataDir, 'lab', 'tmp', `${token}.json`);
}

async function readTmp(dataDir, token) {
  return readJsonFile(tmpFile(dataDir, token), null);
}

async function writeTmp(dataDir, token, value) {
  await writeJsonFile(tmpFile(dataDir, token), value, { pretty: false });
}

function guessReportColumn(headers) {
  const keywords = ['检查所见', '超声所见', '所见', '报告', '结果', '内容', '文本', '诊断', '结论'];
  let best = '';
  let bestScore = 0;
  for (const header of headers) {
    const text = String(header);
    let score = 0;
    keywords.forEach((kw, index) => {
      if (text.includes(kw)) score += (keywords.length - index);
    });
    if (score > bestScore) {
      bestScore = score;
      best = header;
    }
  }
  return best || headers[headers.length - 1] || '';
}

function guessConclusionColumn(headers) {
  const keywords = ['检查结论', '超声提示', '结论', '诊断', '提示'];
  let best = '';
  let bestScore = 0;
  for (const header of headers) {
    const text = String(header);
    let score = 0;
    keywords.forEach((kw, index) => {
      if (text.includes(kw)) score += (keywords.length - index);
    });
    if (score > bestScore) {
      bestScore = score;
      best = header;
    }
  }
  return best;
}

/** 把「所见」与「结论」拼成一份完整报告 */
function composeHospitalReport(findings, conclusion) {
  const f = String(findings || '').trim();
  const c = String(conclusion || '').trim();
  if (!c) return f;
  if (!f) return c;
  const hasHeading = /(?:超声提示|影像结论|内镜诊断|检查结论|检查提示|超声结论|提示|结论|诊断)\s*[:：]/.test(c);
  return hasHeading ? `${f}\n\n${c}` : `${f}\n\n超声提示：\n${c}`;
}

/**
 * 语音直跑：正式报告在源表里常拆成「检查所见」「检查结论」等多列。
 * 按表格列顺序合并 —— 第一列当主体（所见），其余合并成结论段。
 */
function composeReportColumns(values) {
  const parts = values.map(value => String(value || '').trim()).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0];
  return composeHospitalReport(parts[0], parts.slice(1).join('\n'));
}

function formatIssuesText(issues) {
  if (!issues?.length) return '无明显问题';
  return issues.map(item => {
    const severity = item.severity ? `【${item.severity}】` : '';
    return `${severity}${item.scope} · ${item.type}：${item.description}${item.evidence ? `（依据：${item.evidence}）` : ''}`;
  }).join('\n');
}

function sendBuffer(res, buffer, filename) {
  res.writeHead(200, {
    'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'content-length': buffer.length
  });
  res.end(buffer);
}

function emptyTemplateParts() {
  return { findings: '', conclusion: '' };
}

/**
 * 解析两个场景各自绑定的院内模板。
 * 场景二模板用于生成报告（提供骨架与默认结论）；场景一模板可选，
 * 选了就让「语音转文字修正」提示词也能引用模板字段，没选则沿用场景二那份。
 * 解析结果会快照进 run，跑批与续跑都读快照，保证历史记录可复现。
 */
async function resolveScenarioTemplates(dataDir, scenario1, scenario2) {
  const result = {
    templateText: '', templateParts: emptyTemplateParts(),
    template1Text: '', template1Parts: emptyTemplateParts()
  };
  if (!scenario1?.templateId && !scenario2?.templateId) return result;
  await ensureDefaultHospitalTemplate(dataDir);
  const templates = await loadHospitalTemplates(dataDir);
  const apply = (scenario, label) => {
    if (!scenario?.templateId) return null;
    const tpl = templates.find(item => item.id === scenario.templateId);
    if (!tpl) throw new Error(`${label}绑定的院内报告模板不存在，请重新配置`);
    scenario.templateName = tpl.name || '';
    return {
      text: tpl.content || composeTemplateContent(tpl.findings, tpl.conclusion),
      parts: { findings: tpl.findings || '', conclusion: tpl.conclusion || '' }
    };
  };
  const second = apply(scenario2, '场景二');
  if (second) {
    result.templateText = second.text;
    result.templateParts = second.parts;
  }
  const first = apply(scenario1, '场景一');
  if (first) {
    result.template1Text = first.text;
    result.template1Parts = first.parts;
  }
  return result;
}

/** 语音直跑：从表头里猜「原始语音转写文本」列 */
function guessVoiceColumn(headers, exclude = '') {
  const keywords = ['原始语音', '语音转写', '语音文本', '转写文本', '语音', '转写', '口述', '识别', '录音', '原始'];
  let best = '';
  let bestScore = 0;
  for (const header of headers) {
    if (header === exclude) continue;
    const text = String(header);
    let score = 0;
    keywords.forEach((kw, index) => {
      if (text.includes(kw)) score += (keywords.length - index);
    });
    if (score > bestScore) {
      bestScore = score;
      best = header;
    }
  }
  return best;
}

/** 语音直跑：把工作表转成前端选列所需的信息（含猜测的语音列/报告列与预览） */
function describeDirectSheet(sheet, index) {
  const voiceColumn = guessVoiceColumn(sheet.headers);
  const rest = sheet.headers.filter(header => header !== voiceColumn);
  // 正式报告常拆成「检查所见 + 检查结论」两列，这里把两列都猜出来默认勾上
  const reportBody = guessReportColumn(rest);
  const conclusionColumn = guessConclusionColumn(rest.filter(header => header !== reportBody));
  return {
    sheetIndex: index,
    sheetName: sheet.name,
    headers: sheet.headers,
    suggestedVoiceColumn: voiceColumn,
    suggestedReportColumn: reportBody,
    suggestedReportColumns: [reportBody, conclusionColumn].filter(Boolean),
    totalRows: sheet.rows.length,
    preview: sheet.rows.slice(0, 5)
  };
}

/** 对比分析导入的六个标准字段（顺序即页面展示顺序） */
const COMPARE_IMPORT_FIELDS = [
  { key: 'voiceText', label: '本段口述', hint: '语音转写原文' },
  { key: 'fixedText', label: '修正结果', hint: '场景一输出的清洗后口述' },
  { key: 'genFindings', label: '生成所见', hint: '场景二输出的超声所见' },
  { key: 'genConclusion', label: '生成结论', hint: '场景二输出的超声提示' },
  { key: 'finalFindings', label: '正式报告所见', hint: '院内最终发布的超声所见' },
  { key: 'finalConclusion', label: '正式报告结论', hint: '院内最终发布的超声提示' }
];

/**
 * 按表头关键词猜六列。
 * 按优先级匹配，命中即用；已占用的列不重复分配，
 * 保证「生成所见」不会抢到「正式报告所见」。
 */
function guessCompareColumns(headers) {
  const used = new Set();
  const pick = patterns => {
    for (const pattern of patterns) {
      const found = headers.find(header => !used.has(header) && pattern.test(String(header)));
      if (found) {
        used.add(found);
        return found;
      }
    }
    return '';
  };
  const voiceText = pick([/本段口述/, /原始口述/, /口述/, /语音转写/, /转写/, /语音/]);
  const fixedText = pick([/修正结果/, /语音修正/, /清洗后/, /修正后/, /场景一/]);
  const genFindings = pick([/生成.*所见/, /模型.*所见/]);
  const genConclusion = pick([/生成.*结论/, /生成.*提示/, /模型.*结论/]);
  const finalFindings = pick([/正式.*所见/, /最终.*所见/, /标准.*所见/]);
  const finalConclusion = pick([/正式.*结论/, /正式.*提示/, /最终.*结论/, /标准.*结论/]);
  // 兜底：剩下没人认领的「所见 / 结论」列，按表格列顺序补给还缺的字段
  const takeLeftover = (regex, current) => {
    if (current) return current;
    const found = headers.find(header => !used.has(header) && regex.test(String(header)));
    if (found) used.add(found);
    return found || '';
  };
  return {
    voiceText,
    fixedText,
    genFindings: takeLeftover(/所见/, genFindings),
    genConclusion: takeLeftover(/结论|提示/, genConclusion),
    finalFindings: takeLeftover(/所见/, finalFindings),
    finalConclusion: takeLeftover(/结论|提示/, finalConclusion)
  };
}

/**
 * 补齐前端渲染与导出需要的派生数据（不落盘）：
 *   diff   —— 生成报告与正式报告的差异标注，前端直接在原文上高亮
 *   report —— 四列一行的预览文本，导出 Excel 也用同一份
 *
 * 同时把历史批次里「生成值与正式值本来就相同」的假差别点洗掉：
 * 过滤逻辑在 dropNonDifferences 里，这里只做展示层清洗，不改磁盘数据，
 * 保证老批次重新打开时看到的也是干净结果（不必重跑）。
 */
function decorateCompareImport(batch) {
  if (!batch) return batch;
  const cases = (batch.cases || []).map(item => {
    const analysis = item.analysis && Array.isArray(item.analysis.differences)
      ? dropNonDifferences(item.analysis).case
      : item.analysis;
    return {
      ...item,
      analysis,
      diff: buildReportDiff(item)
    };
  });
  return { ...batch, cases };
}

/**
 * 导出：主表「四列一行」+ 明细 sheet（差别点 / 问题点）。
 * 用户要的核心是「口述 / 修正结果 / 生成报告 / 正式报告 / 案例结论」并排，
 * 所以主表就用这五列 + 行号，报告所见与结论合并成一格，带换行。
 */
function buildCompareImportExportSheets(batch) {
  const cases = (batch.cases || []).filter(item => isCompareImportCaseUsable(item));
  const joinReport = (findings, conclusion) => {
    const parts = [];
    if (String(findings || '').trim()) parts.push(`【所见】${String(findings).trim()}`);
    if (String(conclusion || '').trim()) parts.push(`【提示】${String(conclusion).trim()}`);
    return parts.join('\n');
  };
  const issueText = analysis => {
    const issues = analysis?.realIssues || [];
    if (!issues.length) return analysis ? '无' : '（未分析）';
    return issues.map((issue, i) => `${i + 1}. 【${issue.target}】${issue.problem}`).join('\n');
  };

  const mainHeaders = ['行号', '本段口述', '修正结果', '生成报告', '正式报告', '案例结论'];
  const mainRows = cases.map(item => [
    item.rowNumber,
    item.voiceText || '',
    item.fixedText || '',
    joinReport(item.genFindings, item.genConclusion),
    joinReport(item.finalFindings, item.finalConclusion),
    issueText(item.analysis)
  ]);

  const diffHeaders = ['行号', '序号', '差别点所在项', '生成报告', '正式报告', '说明', '根因结论'];
  const diffRows = [];
  for (const item of cases) {
    const analysis = item.analysis || {};
    for (const diff of analysis.differences || []) {
      const cause = (analysis.rootCauses || []).find(c => Number(c.seq) === Number(diff.seq));
      diffRows.push([
        item.rowNumber,
        diff.seq,
        diff.location || '',
        diff.generatedValue || '',
        diff.finalValue || '',
        diff.summary || '',
        cause ? `${cause.verdict}｜${cause.reason || cause.checkChain || ''}` : ''
      ]);
    }
  }

  return [
    { name: '四列对照', headers: mainHeaders, rows: mainRows },
    { name: '差别点明细', headers: diffHeaders, rows: diffRows }
  ];
}

function describeCompareSheet(sheet, index) {
  return {
    sheetIndex: index,
    sheetName: sheet.name,
    headers: sheet.headers,
    suggestions: guessCompareColumns(sheet.headers),
    fields: COMPARE_IMPORT_FIELDS,
    totalRows: sheet.rows.length,
    preview: sheet.rows.slice(0, 5)
  };
}

/**
 * 处理 /api/lab/* 请求。命中返回 true，未命中返回 false。
 */
export async function handleLabApi({ req, res, url, dataDir, repoRoot = DEFAULT_REPO_ROOT, modelCaller = undefined, helpers }) {
  const { sendJson, readJsonBody, readBufferBody, parseMultipartFile } = helpers;
  const { pathname } = url;

  // ============ 平台能力接口 (/api/platform/*) ============
  if (pathname === '/api/platform/manifest' && req.method === 'GET') {
    const manifest = await loadManifest(repoRoot);
    const activeVersion = manifest.active_version;
    sendJson(res, 200, { manifest, activeVersion, versionInfo: manifest.versions?.[activeVersion] || null });
    return true;
  }

  if (pathname === '/api/platform/validate' && req.method === 'POST') {
    const result = await validateRepository(repoRoot);
    sendJson(res, 200, result);
    return true;
  }

  if (pathname === '/api/platform/harnesses' && req.method === 'GET') {
    sendJson(res, 200, { harnesses: listHarnesses() });
    return true;
  }

  if (pathname === '/api/platform/sync-manifest-scheme' && req.method === 'POST') {
    const body = await readJsonBody(req).catch(() => ({}));
    const bundle = await loadPromptBundle({
      repoRoot,
      dataDir,
      version: typeof body?.version === 'string' ? body.version : ''
    });
    const models = await loadModels(dataDir);
    const enabled = models.filter(m => m.enabled !== false);
    const defaultModel = enabled.find(m => m.adapter !== 'copilot' && /qwen/i.test(m.model || m.name))
      || enabled.find(m => m.adapter !== 'copilot')
      || enabled[0]
      || null;
    await ensureDefaultHospitalTemplate(dataDir);
    const templates = await loadHospitalTemplates(dataDir);
    const defaultTpl = templates.find(t => t.name.includes('常规不含卵泡') || t.name.includes('常规（不含卵泡）'))
      || templates[0]
      || null;

    const schemes = await listPromptSchemes(dataDir);
    const schemeName = String(body?.name || `v${bundle.version} (manifest 同步)`).trim();
    const existing = schemes.find(s => s.name === schemeName);
    const relSchema = bundle.schemaPath ? path.relative(repoRoot, bundle.schemaPath) : '';

    const scheme = await savePromptScheme(dataDir, {
      ...(existing ? { id: existing.id, version: existing.version } : {}),
      name: schemeName,
      harnessId: bundle.defaultHarnessId,
      schemaPath: relSchema,
      scenario1: {
        name: '语音转文字修正',
        promptTemplate: bundle.cleanPrompt,
        modelId: body?.s1ModelId || existing?.scenario1?.modelId || defaultModel?.id || '',
        templateId: body?.templateId || existing?.scenario1?.templateId || defaultTpl?.id || ''
      },
      scenario2: {
        name: '生成报告',
        promptTemplate: bundle.genPrompt,
        modelId: body?.s2ModelId || existing?.scenario2?.modelId || defaultModel?.id || '',
        templateId: body?.templateId || existing?.scenario2?.templateId || defaultTpl?.id || ''
      }
    });
    sendJson(res, 200, { scheme });
    return true;
  }

  if (pathname === '/api/platform/quick-run' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const voiceText = String(body?.voiceText || '').trim();
    if (!voiceText) {
      sendJson(res, 400, { error: '请输入要测试的原始口述文本 (voiceText)' });
      return true;
    }
    const bundle = await loadPromptBundle({
      repoRoot,
      dataDir,
      version: typeof body?.version === 'string' ? body.version : '',
      cleanPath: typeof body?.cleanPath === 'string' ? body.cleanPath : '',
      genPath: typeof body?.genPath === 'string' ? body.genPath : '',
      schemaPath: typeof body?.schemaPath === 'string' ? body.schemaPath : '',
      schemeId: typeof body?.schemeId === 'string' ? body.schemeId : ''
    });
    const cleanPrompt = typeof body?.cleanPrompt === 'string' && body.cleanPrompt.trim() ? body.cleanPrompt : bundle.cleanPrompt;
    const genPrompt = typeof body?.genPrompt === 'string' && body.genPrompt.trim() ? body.genPrompt : bundle.genPrompt;

    const models = await loadModels(dataDir);
    const enabled = models.filter(m => m.enabled !== false);
    const pick = id => (id ? enabled.find(m => m.id === id) : null);
    const fallbackModel = enabled.find(m => m.adapter !== 'copilot') || enabled[0] || null;
    const model1 = pick(body?.s1ModelId) || pick(body?.modelId) || fallbackModel;
    const model2 = pick(body?.s2ModelId) || pick(body?.modelId) || model1;
    if (!model1 || !model2) {
      sendJson(res, 400, { error: '未找到可用的启用模型，请先在「模型配置」中新增或启用模型' });
      return true;
    }

    await ensureDefaultHospitalTemplate(dataDir);
    const templates = await loadHospitalTemplates(dataDir);
    const templateMap = Object.fromEntries(templates.map(t => [t.id, t]));
    const template = (body?.templateId ? templates.find(t => t.id === body.templateId) : null)
      || templates.find(t => t.name.includes('常规不含卵泡') || t.name.includes('常规（不含卵泡）'))
      || templates[0]
      || { id: '', name: '', findings: '', conclusion: '', content: '' };

    const harnessId = String(body?.harnessId || bundle.defaultHarnessId || 'v2-structured');
    const result = await runSingleCase({
      idx: 1,
      rowNumber: 1,
      voiceText,
      finalReport: String(body?.finalReport || '')
    }, {
      cleanPrompt,
      genPrompt,
      schema: bundle.schema,
      expectedMode: bundle.mode,
      harness: harnessId,
      repoRoot,
      model1,
      model2,
      template,
      templateMap,
      templateAutoSelect: Boolean(body?.templateAutoSelect),
      gateSettings: body?.gateSettings || null,
      ...(modelCaller ? { modelCaller } : {})
    });

    sendJson(res, 200, {
      ok: Boolean(result.scenario1Status === '成功' && result.scenario2Status === '成功'),
      result,
      reportText: result.scenario2ReportText || '',
      audit: result.clinicalAudit,
      harnessTrace: result.harnessTrace
    });
    return true;
  }

  if (!pathname.startsWith('/api/lab/')) return false;

  // ============ 历史报告：上传解析 ============
  if (pathname === '/api/lab/reports/upload' && req.method === 'POST') {
    const body = await readBufferBody(req);
    const contentType = req.headers['content-type'] || '';
    const uploaded = contentType.includes('multipart/form-data')
      ? parseMultipartFile(body, contentType)
      : { filename: 'import.xlsx', data: body };
    const sheetNames = listWorksheets(uploaded.data);
    const sheets = sheetNames
      .map((name, index) => {
        const parsed = parseWorkbookGeneric(uploaded.data, index);
        return { name: parsed.sheetName || name, headers: parsed.headers, rows: parsed.rows };
      })
      .filter(sheet => sheet.headers.length);
    if (!sheets.length) {
      sendJson(res, 400, { error: '未从 Excel 中解析到表头' });
      return true;
    }
    const token = crypto.randomUUID().slice(0, 8);
    await writeTmp(dataDir, token, { filename: uploaded.filename, sheets });
    const first = sheets[0];
    sendJson(res, 200, {
      token,
      filename: uploaded.filename,
      sheets: sheets.map(sheet => sheet.name),
      sheetIndex: 0,
      sheetName: first.name,
      headers: first.headers,
      suggestedColumn: guessReportColumn(first.headers),
      suggestedConclusionColumn: guessConclusionColumn(first.headers),
      totalRows: first.rows.length,
      preview: first.rows.slice(0, 5)
    });
    return true;
  }

  if (pathname === '/api/lab/reports/preview-sheet' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const tmp = (await readTmp(dataDir, body.token)) || {};
    const index = Number(body.sheetIndex) || 0;
    const sheet = tmp.sheets?.[index];
    if (!sheet) {
      sendJson(res, 404, { error: '工作表不存在，请重新上传' });
      return true;
    }
    sendJson(res, 200, {
      sheetIndex: index,
      sheetName: sheet.name,
      headers: sheet.headers,
      suggestedColumn: guessReportColumn(sheet.headers),
      suggestedConclusionColumn: guessConclusionColumn(sheet.headers),
      totalRows: sheet.rows.length,
      preview: sheet.rows.slice(0, 5)
    });
    return true;
  }

  // ============ 历史报告：确认入库 ============
  if (pathname === '/api/lab/reports/confirm' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const tmp = (await readTmp(dataDir, body.token)) || {};
    const sheet = tmp.sheets?.[Number(body.sheetIndex) || 0];
    if (!sheet) {
      sendJson(res, 400, { error: '工作表不存在，请重新上传' });
      return true;
    }
    const column = body.reportColumn || guessReportColumn(sheet.headers);
    if (!column || !sheet.headers.includes(column)) {
      sendJson(res, 400, { error: '请选择有效的「检查所见」列' });
      return true;
    }
    // 可选：再指定「检查结论」列，与所见合并成一份完整报告
    const conclusionColumn = body.conclusionColumn && sheet.headers.includes(body.conclusionColumn)
      ? body.conclusionColumn
      : '';
    const excluded = new Set(['rowNumber', column, conclusionColumn].filter(Boolean));
    const reports = sheet.rows
      .map(row => {
        const findings = String(row[column] || '').trim();
        const conclusion = conclusionColumn ? String(row[conclusionColumn] || '').trim() : '';
        return {
          rowNumber: row.rowNumber,
          reportText: composeHospitalReport(findings, conclusion),
          extra: Object.fromEntries(Object.entries(row).filter(([key]) => !excluded.has(key)))
        };
      })
      .filter(item => item.reportText);
    if (!reports.length) {
      sendJson(res, 400, { error: `所选列「${column}」没有有效内容` });
      return true;
    }
    const batch = await saveReportBatch(dataDir, {
      name: body.name || `${tmp.filename || '导入'} ${new Date().toLocaleString('zh-CN')}`,
      filename: tmp.filename,
      sheetName: sheet.name,
      reportColumn: conclusionColumn ? `${column} + ${conclusionColumn}` : column,
      columns: sheet.headers,
      reports
    });
    await rm(tmpFile(dataDir, body.token), { force: true });
    sendJson(res, 200, { batch: { ...batch, reports: undefined }, total: reports.length });
    return true;
  }

  if (pathname === '/api/lab/reports/batches' && req.method === 'GET') {
    sendJson(res, 200, { batches: await listReportBatches(dataDir) });
    return true;
  }

  const reportBatchMatch = pathname.match(/^\/api\/lab\/reports\/batches\/([^/]+)$/);
  if (reportBatchMatch) {
    const id = decodeURIComponent(reportBatchMatch[1]);
    if (req.method === 'GET') {
      const batch = await getReportBatch(dataDir, id);
      if (!batch) {
        sendJson(res, 404, { error: '报告批次不存在' });
        return true;
      }
      sendJson(res, 200, { batch });
      return true;
    }
    if (req.method === 'DELETE') {
      await deleteReportBatch(dataDir, id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // ============ 口述生成模板（多套：名称 + 提示词） ============
  if (pathname === '/api/lab/voice-templates') {
    if (req.method === 'GET') {
      try {
        sendJson(res, 200, { templates: await listVoiceTemplates(dataDir) });
      } catch (error) {
        sendJson(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST') {
      try {
        sendJson(res, 200, { template: await saveVoiceTemplate(dataDir, await readJsonBody(req)) });
      } catch (error) {
        sendJson(res, 400, { error: error.message });
      }
      return true;
    }
  }

  const voiceTemplateMatch = pathname.match(/^\/api\/lab\/voice-templates\/([^/]+)$/);
  if (voiceTemplateMatch && req.method === 'DELETE') {
    try {
      await deleteVoiceTemplate(dataDir, decodeURIComponent(voiceTemplateMatch[1]));
      sendJson(res, 200, { ok: true });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  // ============ 口述生成规则（旧的单套接口，读写「默认模板」，保留兼容） ============
  if (pathname === '/api/lab/voice-rules') {
    if (req.method === 'GET') {
      sendJson(res, 200, { rules: await loadVoiceRules(dataDir) });
      return true;
    }
    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { rules: await saveVoiceRules(dataDir, body) });
      return true;
    }
  }

  // ============ 口述样例生成 ============
  if (pathname === '/api/lab/voice-batches/generate' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const rules = await loadVoiceRules(dataDir);
    const promptTemplate = body.promptTemplate || rules.promptTemplate;
    const voiceBatchId = body.voiceBatchId || `voice-${crypto.randomUUID().slice(0, 8)}`;
    if (activeVoiceTasks.has(voiceBatchId)) {
      sendJson(res, 409, { error: '该批次正在生成中' });
      return true;
    }
    if (!String(promptTemplate).includes('{finalReport}')) {
      sendJson(res, 400, { error: '口述生成提示词必须包含 {finalReport} 占位符' });
      return true;
    }

    // 重新生成：复用已有批次的来源报告批次 / 模型 / 名称（请求里显式给了就用请求的）
    const existing = body.voiceBatchId ? await getVoiceBatch(dataDir, body.voiceBatchId) : null;
    const reportBatchId = String(body.reportBatchId || existing?.reportBatchId || '');
    const modelId = String(body.modelId || existing?.modelId || '');
    const batchName = body.name || existing?.name || `口述样例 ${new Date().toLocaleString('zh-CN')}`;
    const keepSucceeded = body.keepSucceeded === true;
    // 批次里留一份「用的哪套模板 + 当时的提示词」快照，方便事后核对
    const templateId = String(body.templateId || existing?.templateId || '');
    const templateName = String(body.templateName || existing?.templateName || '');

    if (!reportBatchId) { sendJson(res, 400, { error: '请选择报告批次' }); return true; }
    if (!modelId) { sendJson(res, 400, { error: '请选择生成模型' }); return true; }
    const reportBatch = await getReportBatch(dataDir, reportBatchId);
    if (!reportBatch) { sendJson(res, 400, { error: '所选报告批次不存在，请重新选择' }); return true; }
    const models = await loadModels(dataDir);
    if (!models.some(model => model.id === modelId)) {
      sendJson(res, 400, { error: '所选模型不存在，请先在「模型配置」中新增' });
      return true;
    }

    // 「重跑失败项」时把原有成功的样例带过去保留
    const keepCases = keepSucceeded
      ? (existing?.cases || []).filter(item => item.status === '成功' && String(item.voiceText || '').trim())
      : [];

    activeVoiceTasks.add(voiceBatchId);
    // 先落盘（可能带保留项的）批次，便于前端立刻看到进度
    await saveVoiceBatch(dataDir, {
      id: voiceBatchId,
      name: batchName,
      reportBatchId,
      modelId,
      reportBatchName: reportBatch.name,
      templateId,
      templateName,
      promptTemplate,
      cases: keepCases
    });
    generateVoiceCases({
      dataDir,
      reportBatchId,
      modelId,
      templateId,
      templateName,
      promptTemplate,
      concurrency: Math.max(1, Math.min(Number(body.concurrency) || 3, 8)),
      voiceBatchId,
      name: batchName,
      maxCases: Number(body.maxCases) || 0,
      keepCases
    })
      .then(batch => console.log(`口述生成完成: ${batch.id}，${batch.cases.length} 条`))
      .catch(error => console.error(`口述生成失败: ${voiceBatchId}`, error?.message || error))
      .finally(() => activeVoiceTasks.delete(voiceBatchId));
    sendJson(res, 200, { batchId: voiceBatchId });
    return true;
  }

  if (pathname === '/api/lab/voice-batches' && req.method === 'GET') {
    sendJson(res, 200, { batches: await listVoiceBatches(dataDir) });
    return true;
  }

  const voiceBatchProgressMatch = pathname.match(/^\/api\/lab\/voice-batches\/([^/]+)\/progress$/);
  if (voiceBatchProgressMatch && req.method === 'GET') {
    const id = decodeURIComponent(voiceBatchProgressMatch[1]);
    const batch = await getVoiceBatch(dataDir, id);
    if (!batch) {
      sendJson(res, 404, { error: '口述批次不存在' });
      return true;
    }
    sendJson(res, 200, { progress: voiceBatchSummary(batch), generating: activeVoiceTasks.has(id) });
    return true;
  }

  const voiceBatchExportMatch = pathname.match(/^\/api\/lab\/voice-batches\/([^/]+)\/export$/);
  if (voiceBatchExportMatch && req.method === 'GET') {
    const batch = await getVoiceBatch(dataDir, decodeURIComponent(voiceBatchExportMatch[1]));
    if (!batch) {
      sendJson(res, 404, { error: '口述批次不存在' });
      return true;
    }
    const headers = ['序号', '口述（语音转写）', '最终规范报告', '生成状态', '调用模型', '用时(ms)', '错误'];
    const rows = batch.cases.map((item, index) => [
      index + 1,
      item.voiceText,
      item.finalReport,
      item.status,
      batch.modelName,
      item.durationMs,
      item.error || ''
    ]);
    const buffer = exportWorkbook([{ name: '口述样例', headers, rows }]);
    sendBuffer(res, buffer, `口述样例-${batch.name}.xlsx`);
    return true;
  }

  const voiceBatchMatch = pathname.match(/^\/api\/lab\/voice-batches\/([^/]+)$/);
  if (voiceBatchMatch) {
    const id = decodeURIComponent(voiceBatchMatch[1]);
    if (req.method === 'GET') {
      const batch = await getVoiceBatch(dataDir, id);
      if (!batch) {
        sendJson(res, 404, { error: '口述批次不存在' });
        return true;
      }
      const summaryOnly = url.searchParams.get('summary') === '1';
      if (summaryOnly) {
        sendJson(res, 200, { batch: { ...voiceBatchSummary(batch), cases: (batch.cases || []).map(item => ({ id: item.id, sourceRow: item.sourceRow, status: item.status, hasVoice: !!item.voiceText })) }, generating: activeVoiceTasks.has(id) });
      } else {
        sendJson(res, 200, { batch, generating: activeVoiceTasks.has(id) });
      }
      return true;
    }
    if (req.method === 'DELETE') {
      await deleteVoiceBatch(dataDir, id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // ============ 语音直跑：导入「原始语音转写文本 + 正式发布报告」 ============
  // 与「口述样例」相反：这里不反向生成口述，而是直接拿真实的语音转写文本，
  // 依次跑场景一（语音修正）与场景二（生成报告），再与正式报告做对比评测。
  if (pathname === '/api/lab/direct/upload' && req.method === 'POST') {
    const buffer = await readBufferBody(req);
    const contentType = req.headers['content-type'] || '';
    const uploaded = contentType.includes('multipart/form-data')
      ? parseMultipartFile(buffer, contentType)
      : { filename: 'import.xlsx', data: buffer };
    let sheets;
    try {
      const sheetNames = listWorksheets(uploaded.data);
      sheets = sheetNames
        .map((sheetName, index) => {
          const parsed = parseWorkbookGeneric(uploaded.data, index);
          return { name: parsed.sheetName || sheetName, headers: parsed.headers, rows: parsed.rows };
        })
        .filter(sheet => sheet.headers.length);
    } catch (error) {
      sendJson(res, 400, { error: error.message || '解析 Excel 失败，请确认文件是 .xls 或 .xlsx' });
      return true;
    }
    if (!sheets.length) {
      sendJson(res, 400, { error: '未从 Excel 中解析到表头' });
      return true;
    }
    const token = crypto.randomUUID().slice(0, 8);
    await writeTmp(dataDir, token, { filename: uploaded.filename, sheets });
    sendJson(res, 200, {
      token,
      filename: uploaded.filename,
      sheets: sheets.map(sheet => sheet.name),
      ...describeDirectSheet(sheets[0], 0)
    });
    return true;
  }

  if (pathname === '/api/lab/direct/preview-sheet' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const tmp = (await readTmp(dataDir, body.token)) || {};
    const index = Number(body.sheetIndex) || 0;
    const sheet = tmp.sheets?.[index];
    if (!sheet) {
      sendJson(res, 404, { error: '工作表不存在，请重新上传' });
      return true;
    }
    sendJson(res, 200, describeDirectSheet(sheet, index));
    return true;
  }

  if (pathname === '/api/lab/direct/confirm' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const tmp = (await readTmp(dataDir, body.token)) || {};
    const index = Number(body.sheetIndex) || 0;
    const sheet = tmp.sheets?.[index];
    if (!sheet) {
      sendJson(res, 400, { error: '工作表不存在，请重新上传' });
      return true;
    }
    const voiceColumn = sheet.headers.includes(body.voiceColumn) ? body.voiceColumn : guessVoiceColumn(sheet.headers);
    // 正式报告支持多列（常见的「检查所见 + 检查结论」），按表格列顺序合并；兼容只传单列的旧参数
    const rawColumns = Array.isArray(body.reportColumns) && body.reportColumns.length
      ? body.reportColumns
      : [body.reportColumn];
    const picked = new Set(rawColumns.filter(column => column && column !== voiceColumn && sheet.headers.includes(column)));
    const reportColumns = sheet.headers.filter(header => picked.has(header));
    if (!voiceColumn || !reportColumns.length) {
      sendJson(res, 400, { error: '请分别选择「原始语音文本」列和「正式报告」列（正式报告可多选，按列顺序拼接）' });
      return true;
    }
    const excluded = new Set(['rowNumber', voiceColumn, ...reportColumns]);
    // 缺语音或缺报告的行保留在批次里（标注失败原因），跑批时只取都齐的行
    const cases = sheet.rows.map(row => {
      const voiceText = String(row[voiceColumn] || '').trim();
      const finalReport = composeReportColumns(reportColumns.map(column => row[column]));
      const usable = !!voiceText && !!finalReport;
      return {
        id: `case-${crypto.randomUUID().slice(0, 8)}`,
        sourceRow: row.rowNumber,
        voiceText,
        finalReport,
        status: usable ? '成功' : '失败',
        durationMs: 0,
        error: usable ? '' : (voiceText ? '正式报告为空' : '原始语音文本为空'),
        extra: Object.fromEntries(Object.entries(row).filter(([key]) => !excluded.has(key)))
      };
    });
    const usable = cases.filter(item => item.status === '成功').length;
    if (!usable) {
      sendJson(res, 400, { error: '所选两列里没有任何一行同时有语音文本和正式报告' });
      return true;
    }
    const batch = await saveDirectBatch(dataDir, {
      name: body.name || `${tmp.filename || '导入'} ${new Date().toLocaleString('zh-CN')}`,
      filename: tmp.filename,
      sheetName: sheet.name,
      voiceColumn,
      reportColumn: reportColumns.join(' + '),
      reportColumns,
      columns: sheet.headers,
      cases
    });
    await rm(tmpFile(dataDir, body.token), { force: true });
    sendJson(res, 200, { batch: directBatchSummary(batch), total: cases.length, usable });
    return true;
  }

  if (pathname === '/api/lab/direct/batches' && req.method === 'GET') {
    sendJson(res, 200, { batches: await listDirectBatches(dataDir) });
    return true;
  }

  const directBatchMatch = pathname.match(/^\/api\/lab\/direct\/batches\/([^/]+)$/);
  if (directBatchMatch) {
    const id = decodeURIComponent(directBatchMatch[1]);
    if (req.method === 'GET') {
      const batch = await getDirectBatch(dataDir, id);
      if (!batch) {
        sendJson(res, 404, { error: '语音批次不存在' });
        return true;
      }
      sendJson(res, 200, { batch });
      return true;
    }
    if (req.method === 'DELETE') {
      await deleteDirectBatch(dataDir, id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // 语音直跑的汇总表：一列一样例，和页面上看到的表格一致
  const directExportMatch = pathname.match(/^\/api\/lab\/direct\/runs\/([^/]+)\/export$/);
  if (directExportMatch && req.method === 'GET') {
    const run = await loadLabRun(dataDir, decodeURIComponent(directExportMatch[1]));
    if (!run) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    const headers = ['序号', '原始语音文本', '语音文字修正结果', '生成报告结果', '正式报告', '问题详情（评测结果）'];
    decorateRunResults(run);
    const rows = (run.results || []).map((item, index) => [
      index + 1,
      item.originalVoice,
      // 失败时写失败原因，不回落成原始语音，否则看不出「到底跑没跑」
      item.scenario1Status === '成功'
        ? (item.scenario1ProcessedText || item.scenario1Output)
        : `场景一调用失败：${item.scenario1Error || '未知原因'}`,
      item.scenario2Status !== '成功'
        ? `场景二调用失败：${item.scenario2Error || '未知原因'}`
        // 报告按书写格式导出（超声所见 / 超声提示），不再导出 JSON 原文
        : (item.scenario2ReportText || scenario2ReportText(item) || item.scenario2Output),
      item.finalReport,
      item.issuesSource === 'model' ? formatIssuesText(modelIssues(item)) : caseEvaluationLabel(item)
    ]);
    const buffer = exportWorkbook([{ name: '语音直跑汇总', headers, rows }]);
    sendBuffer(res, buffer, `语音直跑汇总-${run.id}.xlsx`);
    return true;
  }

  // ============ 对比分析：导入记录（脱离测试任务独立复盘）============
  // 六列：本段口述 / 修正结果 / 生成所见 / 生成结论 / 正式报告所见 / 正式报告结论
  if (pathname === '/api/lab/compare-imports/upload' && req.method === 'POST') {
    const buffer = await readBufferBody(req);
    const contentType = req.headers['content-type'] || '';
    const uploaded = contentType.includes('multipart/form-data')
      ? parseMultipartFile(buffer, contentType)
      : { filename: 'import.xlsx', data: buffer };
    let sheets;
    try {
      const sheetNames = listWorksheets(uploaded.data);
      sheets = sheetNames
        .map((sheetName, index) => {
          const parsed = parseWorkbookGeneric(uploaded.data, index);
          return { name: parsed.sheetName || sheetName, headers: parsed.headers, rows: parsed.rows };
        })
        .filter(sheet => sheet.headers.length);
    } catch (error) {
      sendJson(res, 400, { error: error.message || '解析 Excel 失败，请确认文件是 .xls 或 .xlsx' });
      return true;
    }
    if (!sheets.length) {
      sendJson(res, 400, { error: '未从 Excel 中解析到表头' });
      return true;
    }
    const token = crypto.randomUUID().slice(0, 8);
    await writeTmp(dataDir, token, { filename: uploaded.filename, sheets, purpose: 'compare-import' });
    sendJson(res, 200, {
      token,
      filename: uploaded.filename,
      sheets: sheets.map(sheet => sheet.name),
      ...describeCompareSheet(sheets[0], 0)
    });
    return true;
  }

  if (pathname === '/api/lab/compare-imports/preview-sheet' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const tmp = (await readTmp(dataDir, body.token)) || {};
    const index = Number(body.sheetIndex) || 0;
    const sheet = tmp.sheets?.[index];
    if (!sheet) {
      sendJson(res, 404, { error: '工作表不存在，请重新上传' });
      return true;
    }
    sendJson(res, 200, describeCompareSheet(sheet, index));
    return true;
  }

  if (pathname === '/api/lab/compare-imports/confirm' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const tmp = (await readTmp(dataDir, body.token)) || {};
    const index = Number(body.sheetIndex) || 0;
    const sheet = tmp.sheets?.[index];
    if (!sheet) {
      sendJson(res, 400, { error: '工作表不存在，请重新上传' });
      return true;
    }
    const input = body.mapping || {};
    const mapping = {};
    for (const field of COMPARE_IMPORT_FIELDS) {
      const column = input[field.key];
      mapping[field.key] = sheet.headers.includes(column) ? column : '';
    }
    if (!mapping.voiceText) {
      sendJson(res, 400, { error: '请选择「本段口述」对应的列（根因判断必须靠它）' });
      return true;
    }
    const filled = COMPARE_IMPORT_FIELDS.filter(field => field.key !== 'voiceText' && mapping[field.key]);
    if (!filled.length) {
      sendJson(res, 400, { error: '除「本段口述」外，至少还要映射一列（修正结果 / 生成报告 / 正式报告）' });
      return true;
    }

    const cases = sheet.rows.map(row => {
      const read = key => (mapping[key] ? String(row[mapping[key]] || '').trim() : '');
      const item = {
        id: `case-${crypto.randomUUID().slice(0, 8)}`,
        rowNumber: row.rowNumber,
        sourceRow: row.rowNumber,
        voiceText: read('voiceText'),
        fixedText: read('fixedText'),
        genFindings: read('genFindings'),
        genConclusion: read('genConclusion'),
        finalFindings: read('finalFindings'),
        finalConclusion: read('finalConclusion'),
        analysis: null
      };
      item.usable = isCompareImportCaseUsable(item);
      return item;
    });
    const usable = cases.filter(item => item.usable).length;
    if (!usable) {
      sendJson(res, 400, { error: '所选列里没有任何一行既有本段口述、又有其他内容' });
      return true;
    }
    const batch = await saveCompareImport(dataDir, {
      name: body.name || `${tmp.filename || '导入'} ${new Date().toLocaleString('zh-CN')}`,
      filename: tmp.filename,
      sheetName: sheet.name,
      columns: sheet.headers,
      mapping,
      cases
    });
    await rm(tmpFile(dataDir, body.token), { force: true });
    sendJson(res, 200, { batch: compareImportSummary(batch), total: cases.length, usable });
    return true;
  }

  if (pathname === '/api/lab/compare-imports' && req.method === 'GET') {
    sendJson(res, 200, { batches: await listCompareImports(dataDir) });
    return true;
  }

  // 分析配置（模型列表与默认提示词），供页面初始化下拉与预览
  if (pathname === '/api/lab/compare-imports/config' && req.method === 'GET') {
    const models = await loadModels(dataDir);
    let defaultModelId = '';
    try {
      defaultModelId = pickImportModel(models, '').id;
    } catch {
      defaultModelId = '';
    }
    sendJson(res, 200, {
      models: models.filter(model => model.enabled !== false)
        .map(model => ({ id: model.id, name: model.name, model: model.model, adapter: model.adapter || 'openai' })),
      defaultModelId,
      defaultBatchSize: DEFAULT_IMPORT_BATCH_SIZE,
      defaultRounds: DEFAULT_IMPORT_ROUNDS,
      maxRounds: MAX_IMPORT_ROUNDS,
      promptTemplate: DEFAULT_IMPORT_COMPARE_PROMPT,
      fields: COMPARE_IMPORT_FIELDS
    });
    return true;
  }

  // 一键导出：口述 / 修正结果 / 生成报告 / 正式报告 / 案例结论，可并排成一行
  const compareImportExportMatch = pathname.match(/^\/api\/lab\/compare-imports\/([^/]+)\/export$/);
  if (compareImportExportMatch && req.method === 'GET') {
    const batch = await getCompareImport(dataDir, decodeURIComponent(compareImportExportMatch[1]));
    if (!batch) {
      sendJson(res, 404, { error: '导入记录不存在' });
      return true;
    }
    const sheets = buildCompareImportExportSheets(batch);
    const buffer = exportWorkbook(sheets);
    sendBuffer(res, buffer, `对比分析-${batch.name || batch.id}.xlsx`);
    return true;
  }

  const compareImportAnalyzeMatch = pathname.match(/^\/api\/lab\/compare-imports\/([^/]+)\/analyze$/);
  if (compareImportAnalyzeMatch && req.method === 'POST') {
    const id = decodeURIComponent(compareImportAnalyzeMatch[1]);
    const batch = await getCompareImport(dataDir, id);
    if (!batch) {
      sendJson(res, 404, { error: '导入记录不存在' });
      return true;
    }
    if (activeImportAnalyses.has(id)) {
      sendJson(res, 409, { error: '这份记录正在分析中，请等它跑完' });
      return true;
    }
    const body = await readJsonBody(req).catch(() => ({}));
    if (!body?.modelId) {
      sendJson(res, 400, { error: '请先选择分析模型' });
      return true;
    }
    try {
      selectAnalysisModel(await loadModels(dataDir), body.modelId);
    } catch (error) {
      sendJson(res, 400, { error: error.message });
      return true;
    }
    activeImportAnalyses.add(id);
    importAnalysisCancel.delete(id);
    analyzeImportBatch({
      dataDir,
      batch,
      modelId: body.modelId,
      batchSize: body.batchSize,
      rounds: body.rounds,
      // resume=true 只补没跑完的案例，已完成的结果保留（用于中断后续跑）
      resume: body.resume === true,
      promptTemplate: DEFAULT_IMPORT_COMPARE_PROMPT,
      shouldCancel: () => importAnalysisCancel.has(id)
    })
      .then(result => console.log(`导入记录分析完成: ${result.id}，${result.analysis?.analyzedCases || 0} 条`))
      .catch(async error => {
        console.error(`导入记录分析失败: ${id}`, error?.message || error);
        batch.analysis = { ...batch.analysis, status: 'failed', error: error.message, finishedAt: new Date().toISOString() };
        await saveCompareImport(dataDir, batch);
      })
      .finally(() => {
        activeImportAnalyses.delete(id);
        importAnalysisCancel.delete(id);
      });
    sendJson(res, 200, { batchId: id, started: true });
    return true;
  }

  // 停止分析：只打标记，让 analyzeImportBatch 在下一批开始前收手，
  // 已完成的案例结果保留（每批都已落盘），不会丢。
  const compareImportCancelMatch = pathname.match(/^\/api\/lab\/compare-imports\/([^/]+)\/cancel$/);
  if (compareImportCancelMatch && req.method === 'POST') {
    const id = decodeURIComponent(compareImportCancelMatch[1]);
    if (!activeImportAnalyses.has(id)) {
      // 没有活动任务却还留着 running，说明是上次服务重启遗留的僵尸状态，直接修正
      const stale = await getCompareImport(dataDir, id);
      if (stale?.analysis?.status === 'running') {
        stale.analysis = { ...stale.analysis, status: 'partial', cancelled: true, finishedAt: new Date().toISOString(), error: '' };
        await saveCompareImport(dataDir, stale);
        sendJson(res, 200, { ok: true, note: '该任务已不在运行，已把残留的「分析中」状态改为「已停止」' });
        return true;
      }
      sendJson(res, 404, { error: '这份记录当前没有在分析' });
      return true;
    }
    importAnalysisCancel.add(id);
    sendJson(res, 200, { ok: true, cancelling: true });
    return true;
  }

  const compareImportMatch = pathname.match(/^\/api\/lab\/compare-imports\/([^/]+)$/);
  if (compareImportMatch) {
    const id = decodeURIComponent(compareImportMatch[1]);
    if (req.method === 'GET') {
      const batch = await getCompareImport(dataDir, id);
      if (!batch) {
        sendJson(res, 404, { error: '导入记录不存在' });
        return true;
      }
      sendJson(res, 200, {
        batch: decorateCompareImport(batch),
        analyzing: isImportBatchRunning(batch, id),
        cancelling: activeImportAnalyses.has(id) && importAnalysisCancel.has(id),
        // 上次跑到一半被中断（服务重启/进程被杀），前端要提示「可以继续」而不是「已完成」
        orphaned: isImportBatchOrphaned(batch, id)
      });
      return true;
    }
    if (req.method === 'DELETE') {
      if (isImportBatchRunning(await getCompareImport(dataDir, id), id)) {
        sendJson(res, 409, { error: '正在分析中，请先点「停止分析」再删除' });
        return true;
      }
      await deleteCompareImport(dataDir, id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // ============ 场景配置 ============
  if (pathname === '/api/lab/scenarios') {
    if (req.method === 'GET') {
      sendJson(res, 200, { scenarios: await loadScenarios(dataDir) });
      return true;
    }
    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { scenarios: await saveScenarios(dataDir, body) });
      return true;
    }
  }

  // ============ 对比分析提示词配置 ============
  if (pathname === '/api/lab/compare-prompts') {
    if (req.method === 'GET') {
      sendJson(res, 200, { prompts: await loadComparePrompts(dataDir) });
      return true;
    }
    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      const issueText = String(body?.issuePrompt ?? '').trim();
      const reviewText = String(body?.reviewPrompt ?? '').trim();
      const adviceText = String(body?.advicePrompt ?? '').trim();
      // 空串表示「恢复默认」，不做占位符校验
      if (issueText && !issueText.includes('{cases}')) {
        sendJson(res, 400, { error: '「问题详情」提示词必须包含 {cases} 占位符' });
        return true;
      }
      if (reviewText && (!reviewText.includes('{cases}') || !reviewText.includes('{issuesJson}'))) {
        sendJson(res, 400, { error: '「复核」提示词必须同时包含 {cases} 和 {issuesJson} 占位符' });
        return true;
      }
      if (adviceText && !adviceText.includes('{issuesJson}')) {
        sendJson(res, 400, { error: '「修改建议」提示词必须包含 {issuesJson} 占位符' });
        return true;
      }
      sendJson(res, 200, { prompts: await saveComparePrompts(dataDir, body) });
      return true;
    }
  }

  // ============ 测试运行 ============
  if (pathname === '/api/lab/prompt-schemes') {
    if (req.method === 'GET') {
      sendJson(res, 200, { schemes: await listPromptSchemes(dataDir) });
      return true;
    }
    if (req.method === 'POST') {
      try {
        sendJson(res, 200, { scheme: await savePromptScheme(dataDir, await readJsonBody(req)) });
      } catch (error) {
        sendJson(res, 400, { error: error.message });
      }
      return true;
    }
  }

  if (pathname === '/api/lab/runs' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const scenarios = await loadScenarios(dataDir);
    const scheme = body.promptSchemeId
      ? (await listPromptSchemes(dataDir)).find(item => item.id === body.promptSchemeId) : null;
    if (body.promptSchemeId && !scheme) {
      sendJson(res, 400, { error: '提示词方案不存在，请重新选择' });
      return true;
    }
    const scenario1 = structuredClone(scheme?.scenario1 || body.scenario1 || scenarios.scenario1);
    const scenario2 = structuredClone(scheme?.scenario2 || body.scenario2 || scenarios.scenario2);

    let templateText = '';
    let templateParts = { findings: '', conclusion: '' };
    let template1Text = '';
    let template1Parts = { findings: '', conclusion: '' };
    try {
      ({ templateText, templateParts, template1Text, template1Parts } =
        await resolveScenarioTemplates(dataDir, scenario1, scenario2));
    } catch (error) {
      sendJson(res, 400, { error: error.message });
      return true;
    }

    const harnessId = String(body.harnessId || scheme?.harnessId || '');
    const schemaPathRaw = String(body.schemaPath || scheme?.schemaPath || '');
    let schema = null;
    try {
      if (schemaPathRaw) {
        schema = JSON.parse(await readFile(path.resolve(repoRoot, schemaPathRaw), 'utf8'));
      } else if (String(scenario2?.promptTemplate || '').includes('{structuredData}')) {
        const bundle = await loadPromptBundle({ repoRoot, dataDir }).catch(() => null);
        if (bundle?.schema) schema = bundle.schema;
      }
    } catch {
      schema = null;
    }

    const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
    if (activeRuns.has(runId)) {
      sendJson(res, 409, { error: '任务正在运行' });
      return true;
    }
    activeRuns.add(runId);

    // 等初始记录落盘后再返回 runId：否则前端拿到 id 立刻轮询进度，可能读不到文件而误报「任务不存在」。
    // 同时把启动阶段的校验错误回给前端（以前只写日志，用户只看到「任务不存在」）。
    let markPrepared;
    const prepared = new Promise(resolve => { markPrepared = resolve; });
    let startupError = null;
    startLabWorkflow({
      dataDir,
      repoRoot,
      harnessId,
      schema,
      ...(modelCaller ? { modelCaller } : {}),
      voiceBatchId: body.voiceBatchId,
      scenario1,
      scenario2,
      promptScheme: scheme ? { id: scheme.id, name: scheme.name, version: scheme.version, updatedAt: scheme.updatedAt } : null,
      analysisModelId: body.analysisModelId || '',
      gateSettings: body.gateSettings,
      templateText,
      templateParts,
      template1Text,
      template1Parts,
      autoAnalyze: body.autoAnalyze !== false,
      runId,
      name: String(body.name || ''),
      concurrency: Math.max(1, Math.min(Number(body.concurrency) || 2, 8)),
      onPrepared: () => markPrepared()
    })
      .then(run => console.log(`测试完成: ${run.id}，${run.results.length} 条结果`))
      .catch(error => {
        startupError = error;
        console.error(`测试失败: ${runId}`, error?.message || error);
        markPrepared();
      })
      .finally(() => {
        activeRuns.delete(runId);
        markPrepared();
      });

    await prepared;
    if (startupError) {
      sendJson(res, 400, { error: startupError.message || '测试启动失败' });
      return true;
    }
    sendJson(res, 200, { runId });
    return true;
  }

  // ============ 导入 .dtt 报告模板 ============
  if (pathname === '/api/lab/templates/import-dtt' && req.method === 'POST') {
    const buffer = await readBufferBody(req);
    const contentType = req.headers['content-type'] || '';
    const uploaded = contentType.includes('multipart/form-data')
      ? parseMultipartFile(buffer, contentType)
      : { filename: 'template.dtt', data: buffer };
    try {
      const parsed = parseDttTemplate(uploaded.data);
      if (!parsed.findings && !parsed.conclusion) {
        sendJson(res, 400, { error: '.dtt 中未解析到「超声所见」或「超声提示」内容' });
        return true;
      }
      const baseName = String(uploaded.filename || '').replace(/\.dtt$/i, '').trim();
      sendJson(res, 200, {
        findings: parsed.findings,
        conclusion: parsed.conclusion,
        suggestedName: baseName || `导入模板 ${new Date().toLocaleDateString('zh-CN')}`
      });
    } catch (error) {
      sendJson(res, 400, { error: error.message || '解析 .dtt 失败' });
    }
    return true;
  }

  // ============ 历史记录总览 ============
  if (pathname === '/api/lab/history/overview' && req.method === 'GET') {
    const runs = await listLabRuns(dataDir);
    const voiceBatches = await listVoiceBatches(dataDir);
    const reportBatches = await listReportBatches(dataDir);

    let totalCases = 0;
    let scope1 = 0;
    let scope2 = 0;
    let casesWithIssue = 0;
    let evaluatedRuns = 0;
    const statusCount = { completed: 0, interrupted: 0, failed: 0, running: 0 };
    for (const run of runs) {
      totalCases += run.caseCount || 0;
      const summary = getModelSummary(run) || {};
      if (getModelSummary(run)) evaluatedRuns += 1;
      scope1 += summary.scopeCount?.['场景一'] || 0;
      scope2 += summary.scopeCount?.['场景二'] || 0;
      casesWithIssue += summary.casesWithIssue || 0;
      if (statusCount[run.status] !== undefined) statusCount[run.status] += 1;
    }

    sendJson(res, 200, {
      overview: {
        totalRuns: runs.length,
        evaluatedRuns,
        totalCases,
        totalIssues: scope1 + scope2,
        casesWithIssue,
        scopeCount: { 场景一: scope1, 场景二: scope2 },
        statusCount,
        lastRunAt: runs[0]?.startedAt || '',
        totalVoiceBatches: voiceBatches.length,
        totalVoices: voiceBatches.reduce((sum, b) => sum + (b.total || 0), 0),
        totalVoiceSuccess: voiceBatches.reduce((sum, b) => sum + (b.success || 0), 0),
        totalReportBatches: reportBatches.length,
        totalReports: reportBatches.reduce((sum, b) => sum + (b.totalRows || 0), 0)
      }
    });
    return true;
  }

  if (pathname === '/api/lab/runs' && req.method === 'GET') {
    sendJson(res, 200, { runs: (await listLabRuns(dataDir)).map(run => ({ ...run, summary: getModelSummary(run) })) });
    return true;
  }

  // 继续未完成的测试（使用原配置，从断点恢复）
  const runResumeMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/resume$/);
  if (runResumeMatch && req.method === 'POST') {
    const id = decodeURIComponent(runResumeMatch[1]);
    const run = await loadLabRun(dataDir, id);
    if (!run) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    if (run.status === 'completed') {
      sendJson(res, 400, { error: '该任务已完成，无需继续' });
      return true;
    }
    if (activeRuns.has(id)) {
      sendJson(res, 409, { error: '该任务正在运行中' });
      return true;
    }
    const voiceBatch = await getLabCaseBatch(dataDir, run.voiceBatchId);
    if (!voiceBatch) {
      sendJson(res, 400, { error: '原样例批次已被删除，无法继续该任务' });
      return true;
    }
    const body = await readJsonBody(req);

    let templateText = '';
    let templateParts = { findings: '', conclusion: '' };
    let template1Text = '';
    let template1Parts = { findings: '', conclusion: '' };
    try {
      ({ templateText, templateParts, template1Text, template1Parts } =
        await resolveScenarioTemplates(dataDir, run.scenario1, run.scenario2));
    } catch (error) {
      sendJson(res, 400, { error: error.message });
      return true;
    }

    activeRuns.add(id);
    startLabWorkflow({
      dataDir,
      voiceBatchId: run.voiceBatchId,
      scenario1: run.scenario1,
      scenario2: run.scenario2,
      templateText,
      templateParts,
      template1Text,
      template1Parts,
      autoAnalyze: run.autoAnalyze !== false,
      runId: id,
      analysisModelId: body.analysisModelId || '',
      concurrency: Math.max(1, Math.min(Number(body.concurrency) || 2, 8))
    })
      .then(r => console.log(`续跑完成: ${r.id}，${r.results.length} 条结果`))
      .catch(error => console.error(`续跑失败: ${id}`, error?.message || error))
      .finally(() => activeRuns.delete(id));
    sendJson(res, 200, { runId: id });
    return true;
  }

  const runProgressMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/progress$/);
  if (runProgressMatch && req.method === 'GET') {
    const id = decodeURIComponent(runProgressMatch[1]);
    const snap = await loadLabProgress(dataDir, id);
    if (!snap) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    sendJson(res, 200, { run: { ...decorateRunResults(snap), summary: getModelSummary(snap) }, running: activeRuns.has(id),
      analyzing: activeAnalyses.has(id) || (activeRuns.has(id) && snap.analysis?.status === 'running') });
    return true;
  }

  const runExportMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/export$/);
  if (runExportMatch && req.method === 'GET') {
    const run = await loadLabRun(dataDir, decodeURIComponent(runExportMatch[1]));
    if (!run) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    const sheets = buildRunExportSheets(run);
    const buffer = exportWorkbook(sheets);
    sendBuffer(res, buffer, `院内模型测试结果-${run.id}.xlsx`);
    return true;
  }

  // ============ 人工勾选「纳入提示词修改建议」的案例 ============
  const runAdviceScopeMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/advice-scope$/);
  if (runAdviceScopeMatch && req.method === 'PUT') {
    const id = decodeURIComponent(runAdviceScopeMatch[1]);
    const run = await loadLabRun(dataDir, id);
    if (!run) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    if (activeRuns.has(id) || activeAnalyses.has(id)) {
      sendJson(res, 409, { error: '该记录仍在生成或评测，请结束后再修改建议范围' });
      return true;
    }
    const body = await readJsonBody(req).catch(() => ({}));
    const rows = Array.isArray(body?.rows)
      ? [...new Set(body.rows.map(Number).filter(Number.isFinite))].sort((a, b) => a - b)
      : [];
    run.adviceRows = rows;
    await saveLabRun(dataDir, run);
    sendJson(res, 200, { rows });
    return true;
  }

  // ============ 用模型重新分析（问题详情 / 归因到场景）============
  const runAnalyzeMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/analyze$/);
  if (runAnalyzeMatch && req.method === 'POST') {
    const id = decodeURIComponent(runAnalyzeMatch[1]);
    const run = await loadLabRun(dataDir, id);
    if (!run) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    if (run.status !== 'completed') {
      sendJson(res, 400, { error: '请等测试跑完再做模型分析' });
      return true;
    }
    if (activeAnalyses.has(id) || activeRuns.has(id)) {
      sendJson(res, 409, { error: '该记录正在分析中' });
      return true;
    }
    const body = await readJsonBody(req).catch(() => ({}));
    try {
      selectAnalysisModel(await loadModels(dataDir), body?.modelId || run.evaluationModel?.id || '');
    } catch (error) {
      sendJson(res, 400, { error: error.message });
      return true;
    }
    // 读取模型配置后再次检查，防止同时点击重新评测。
    if (activeAnalyses.has(id) || activeRuns.has(id)) {
      sendJson(res, 409, { error: '该记录正在评测中' });
      return true;
    }
    activeAnalyses.add(id);
    analyzeRun({
      dataDir,
      run,
      modelId: body?.modelId || run.evaluationModel?.id || '',
      batchSize: body?.batchSize
    })
      .then(result => console.log(`模型分析完成: ${result.id}，${result.analysis?.analyzedCases || 0} 条`))
      .catch(async error => {
        console.error(`模型分析失败: ${id}`, error?.message || error);
        run.summary = null;
        run.analysis = { ...run.analysis, status: 'failed', error: error.message, finishedAt: new Date().toISOString() };
        await saveLabRun(dataDir, run);
        await saveLabProgress(dataDir, run);
      })
      .finally(() => activeAnalyses.delete(id));
    sendJson(res, 200, { runId: id, started: true });
    return true;
  }

  // ============ 提示词修改建议（基于本次测试的问题分析）============
  const runAdviceMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)\/advice$/);
  if (runAdviceMatch && req.method === 'POST') {
    const run = await loadLabRun(dataDir, decodeURIComponent(runAdviceMatch[1]));
    if (!run) {
      sendJson(res, 404, { error: '任务不存在' });
      return true;
    }
    if (activeRuns.has(run.id) || activeAnalyses.has(run.id) || !getModelSummary(run)) {
      sendJson(res, 400, { error: '请先完成整批模型评测，再生成提示词修改建议' });
      return true;
    }
    const body = await readJsonBody(req).catch(() => ({}));
    // 只把「人工勾选纳入」的案例交给模型；没勾选过（undefined）则沿用全部，保持旧行为
    const picked = Array.isArray(body?.rows)
      ? [...new Set(body.rows.map(Number).filter(Number.isFinite))]
      : (Array.isArray(run.adviceRows) ? run.adviceRows : null);
    const scopedRun = picked
      ? { ...run, results: (run.results || []).filter(item => picked.includes(item.rowNumber)) }
      : run;
    if (!(scopedRun.results || []).some(item => (item.issues || []).length)) {
      sendJson(res, 400, { error: '勾选的案例里没有问题，请先在「纳入建议」列勾选你确认有问题的案例' });
      return true;
    }
    try {
      const result = await generatePromptAdvice({ dataDir, run: scopedRun, modelId: body?.modelId || '' });
      sendJson(res, 200, { ...result, scopeRows: picked || null, scopeCases: scopedRun.results.length });
    } catch (error) {
      sendJson(res, 400, { error: error?.message || '生成建议失败' });
    }
    return true;
  }

  const runMatch = pathname.match(/^\/api\/lab\/runs\/([^/]+)$/);
  if (runMatch) {
    const id = decodeURIComponent(runMatch[1]);
    if (req.method === 'GET') {
      const run = await loadLabRun(dataDir, id);
      if (!run) {
        sendJson(res, 404, { error: '任务不存在' });
        return true;
      }
      // 汇总表里「生成报告结果」要显示可读报告（超声所见/超声提示），不是 JSON 原文
      sendJson(res, 200, { run: { ...decorateRunResults(run), summary: getModelSummary(run) }, running: activeRuns.has(id), analyzing: activeAnalyses.has(id) });
      return true;
    }
    if (req.method === 'DELETE') {
      if (activeRuns.has(id) || activeAnalyses.has(id)) {
        sendJson(res, 409, { error: '记录正在生成或评测，结束后才能删除' });
        return true;
      }
      await deleteLabRun(dataDir, id);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  sendJson(res, 404, { error: `未知的 lab 接口：${pathname}` });
  return true;
}

function buildRunExportSheets(run) {
  const detailHeaders = [
    '序号', '原始口述（语音转写）', '院内正确报告',
    '场景一输出（清洗后口述）', '场景一状态', '场景二输出', '场景二输出（可读报告）', '场景二findings', '场景二conclusion', '场景二状态',
    '问题归类', '问题数'
  ];
  const detailRows = (run.results || []).map((item, index) => [
    index + 1,
    item.originalVoice,
    item.finalReport,
    item.scenario1ProcessedText,
    item.scenario1Status,
    item.scenario2Output,
    item.scenario2ReportText || scenario2ReportText(item),
    item.scenario2Findings,
    item.scenario2Conclusion,
    item.scenario2Status,
    item.issuesSource === 'model' ? formatIssuesText(modelIssues(item)) : caseEvaluationLabel(item),
    item.issuesSource === 'model' ? modelIssues(item).length : '—'
  ]);

  const issueHeaders = ['序号', '归属场景', '问题类型', '严重程度', '问题描述', '依据', '改进建议'];
  const issueRows = [];
  (run.results || []).forEach((item, index) => {
    for (const issueItem of modelIssues(item)) {
      issueRows.push([
        index + 1, issueItem.scope, issueItem.type, issueItem.severity,
        issueItem.description, issueItem.evidence || '', issueItem.suggestion || ''
      ]);
    }
  });

  const summary = getModelSummary(run);
  const waiting = evaluationLabel(run);
  const summaryHeaders = ['指标', '数值'];
  const summaryRows = [
    ['样例总数', run.caseCount ?? run.results?.length ?? 0],
    ['存在问题样例数', summary?.casesWithIssue ?? waiting],
    ['问题样例占比', summary?.issueRate ?? waiting],
    ['场景一（语音修正）问题数', summary?.scopeCount?.['场景一'] ?? waiting],
    ['场景二（生成报告）问题数', summary?.scopeCount?.['场景二'] ?? waiting],
    ['高严重问题数', summary?.severityCount?.['高'] ?? waiting],
    ['中严重问题数', summary?.severityCount?.['中'] ?? waiting],
    ['低严重问题数', summary?.severityCount?.['低'] ?? waiting],
    ['总体结论', summary?.conclusionText || waiting],
    ['场景一模型', `${run.scenario1?.name || ''}（${run.scenario1?.modelName || ''}）`],
    ['场景二模型', `${run.scenario2?.name || ''}（${run.scenario2?.modelName || ''}）`],
    ['使用模板（场景二·生成报告）', run.scenario2?.templateName || ''],
    ['使用模板（场景一·语音修正）', run.scenario1?.templateName || (run.scenario2?.templateName ? '沿用场景二模板' : '')],
    ['提示词方案', run.promptScheme?.name || '历史未命名方案'],
    ['方案版本', run.promptScheme?.version ?? '—'],
    ['语音修正提示词快照', run.scenario1?.promptTemplate || ''],
    ['生成报告提示词快照', run.scenario2?.promptTemplate || ''],
    ['评测状态', waiting],
    ['评测模型', run.analysis?.modelName || run.evaluationModel?.name || ''],
    ['已评测样例数', run.analysis?.analyzedCases || 0]
  ];
  Object.entries(summary?.typeCount || {}).forEach(([type, count]) => {
    summaryRows.push([`问题类型 - ${type}`, count]);
  });

  const sheets = [
    { name: '测试结果', headers: detailHeaders, rows: detailRows },
    { name: '问题明细', headers: issueHeaders, rows: issueRows },
    { name: '问题汇总', headers: summaryHeaders, rows: summaryRows }
  ];
  if (run.gateSettings?.enabled) {
    summaryRows.push(['测试模式', '门禁前后效果对比']);
    summaryRows.push(['门禁地址', run.gateSettings.baseUrl || '']);
    summaryRows.push(['门禁对照汇总', JSON.stringify(run.gateSummary || {})]);
    summaryRows.push(['门禁评测口径', run.evaluationPolicy === 'model-only' ? '同次请求前后报告由独立模型评测，缺失或失败不计为改善；常规分析评价本次生成链路的最终报告' : '历史规则对照，不参与新的模型评测统计']);
    sheets.push({ name: '门禁对照', headers: [
      '原行号', '原始口述', '院内参考报告', '历史直连清洗口述', '历史直连报告', '代理清洗口述', '门禁后报告',
      '门禁状态', '不可用或失败原因', '待复核结论', '服务判定', '服务自评分',
      '本地规则候选问题', '门禁原始判定JSON', '语音缓存门禁JSON', 'traceId', 'hospitalSOID', 'systemSourceNo', '报告调用耗时ms', '门禁前报告', '改进结论', '判断依据', '改进分析详情', '服务是否改动', '服务前后对照JSON', '前报告来源'
    ], rows: (run.results || []).map(item => {
      const e = item.gateEvaluation || {};
      return [item.rowNumber, item.originalVoice, item.finalReport, item.generationRoute === 'gate-only' ? '' : item.scenario1ProcessedText, item.generationRoute === 'gate-only' ? '' : item.scenario2Output,
        e.processedText, e.reportCompare ? JSON.stringify(e.reportCompare.final) : e.reportText, e.status || '未评测', e.reason, e.comparison, e.gate?.verdict,
        e.gate?.score, e.localAssessed === false ? '未进行本地规则评测' : formatIssuesText(e.localIssues), JSON.stringify(e.gate ?? null),
        JSON.stringify(e.speechGate ?? null), e.traceId, e.hospitalSOID, e.systemSourceNo, e.reportDurationMs, e.reportCompare ? JSON.stringify(e.reportCompare.draft) : e.beforeReportText, e.improvement?.verdict || '未评测', e.improvement?.reason, JSON.stringify(e.improvement ?? null), typeof e.reportCompare?.changed === 'boolean' ? (e.reportCompare.changed ? '已改动' : '未改动') : '未提供', JSON.stringify(e.reportCompare ?? null), e.comparisonSource || '历史记录'];
    }) });
  }
  return sheets;
}
