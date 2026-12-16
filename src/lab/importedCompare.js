import { callModel } from '../modelClient.js';
import { loadModels } from '../configStore.js';
import { selectAnalysisModel } from '../../public/analysisModel.js';
import { saveCompareImport, getCompareImport, isCompareImportCaseUsable } from './labStore.js';
import { DEFAULT_IMPORT_COMPARE_PROMPT } from './comparePrompts.js';
import { renderPrompt } from './labRunner.js';

/**
 * 对比分析 · 导入记录模式。
 *
 * 与「测试记录模式」（compareAnalysis.js）的区别：
 *   - 测试记录模式有提示词快照、模板快照、原始 JSON 输出，可以做「规则是否执行」的判定；
 *   - 导入记录模式只有六列文本，没有提示词与模板上下文，因此只做**事实级三段复盘**：
 *       ① 逐条列出「正式报告」与「生成报告」的差别点
 *       ② 对每个差别点按固定顺序做根因定位（修正结果 → 原始口述 → 口述后文更正 → 定责）
 *       ③ 汇出该案例真正成立的问题点（只有场景一/场景二缺陷才算，口述本身缺失或说错不算）
 *
 * 输出按案例落盘（batch.cases[i].analysis），逐批保存，中途中断不丢已完成的部分。
 */

/**
 * 对比分析默认走「院内网关」的 deepseek-v4-1-flash-261017，而不是 api.deepseek.com。
 *
 * 原因：院外 DeepSeek 官方账户已欠费（402），网关模型实测可用且结论与人工评测一致，
 * 单例约 130s。这里只改「导入对比分析」的默认取舍，不动 selectAnalysisModel 的全局语义，
 * 避免影响评测门禁、提示词建议等其他链路。
 */
export const PREFERRED_IMPORT_MODEL = 'deepseek-v4-1-flash-261017';

/**
 * 挑一次对比分析要用的模型：显式指定优先，否则优先匹配 PREFERRED_IMPORT_MODEL，
 * 都匹配不上再退回全局默认（院外 DeepSeek）。
 */
export function pickImportModel(models, modelId = '') {
  if (modelId) return selectAnalysisModel(models, modelId);
  const usable = (models || []).filter(m => m.enabled !== false && m.adapter !== 'copilot');
  const preferred = usable.find(m => String(m.model || '').includes(PREFERRED_IMPORT_MODEL));
  if (preferred) return preferred;
  return selectAnalysisModel(models, '');
}

/** 输出是结构化 JSON（差别点 + 根因 + 问题点），推理模型容易被 reasoning 吃光额度 */
const MIN_TOKENS = 32000;
/** 单案例耗时长，默认 5 分钟对批量太短 */
const CALL_TIMEOUT_MS = 300000;
export const DEFAULT_IMPORT_BATCH_SIZE = 1;
/**
 * 默认跑几轮。
 * 单轮列举式清单必漏（整句多/少、近义词增减最容易漏），多轮独立跑再取并集是唯一可靠办法：
 * 每轮模型注意力落点不同，并集比任何单轮都全。代价是耗时线性增长，所以默认 2 轮、可选 1~3 轮。
 */
export const DEFAULT_IMPORT_ROUNDS = 2;
export const MAX_IMPORT_ROUNDS = 3;

/** 根因结论的固定枚举，前端按它上色与统计 */
export const VERDICTS = [
  '场景一缺陷', '场景二缺陷', '口述错误', '疑似语音识别错误', '正式报告改动', '口述缺失', '双方无问题', '无法判断'
];
/** 问题点归属 */
export const ISSUE_TARGETS = ['场景一', '场景二', '口述', '无'];
/**
 * 四环节逐项判定里允许的状态值。
 * 注意「正式报告改动」也是合法状态：⑤端的状态是「正式报告相对链路被改动了」，
 * 不能归到「不适用」（不适用＝这一环节根本没参与判定），否则这个结论会在归一化时丢掉。
 */
export const CHAIN_STATES = ['正确', '缺失', '丢失', '多出', '改写', '原文有误', '疑似识别错误', '正式报告改动', '无法判断', '不适用'];

const stripFences = text => {
  const value = String(text || '').trim();
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return (fence ? fence[1] : value).trim();
};

function safeJson(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * 组装单案例的材料块。
 * 六列里「修正结果」是场景一输出，「生成所见 / 生成结论」是场景二输出，
 * 「正式报告所见 / 正式报告结论」是院内最终发布的报告。
 */
export function buildImportCaseBlock(item, index) {
  const dash = value => String(value || '').trim() || '（空）';
  return [
    `【案例 ${index}｜行号 ${item.rowNumber}】`,
    '◆ 本段口述（语音转写原文）：',
    dash(item.voiceText),
    '◆ 修正结果（场景一输出，清洗后口述）：',
    dash(item.fixedText),
    '◆ 生成所见（场景二输出·超声所见）：',
    dash(item.genFindings),
    '◆ 生成结论（场景二输出·超声提示）：',
    dash(item.genConclusion),
    '◆ 正式报告所见（院内最终发布·超声所见）：',
    dash(item.finalFindings),
    '◆ 正式报告结论（院内最终发布·超声提示）：',
    dash(item.finalConclusion)
  ].join('\n');
}

/** 收敛一条差别点 */
function normalizeDifference(raw, seq) {
  const text = value => String(value ?? '').trim();
  const location = text(raw?.location ?? raw?.item ?? raw?.field);
  const summary = text(raw?.summary ?? raw?.desc ?? raw?.description);
  if (!location && !summary) return null;
  return {
    seq: Number(raw?.seq) || seq,
    location,
    finalValue: text(raw?.finalValue ?? raw?.final),
    generatedValue: text(raw?.generatedValue ?? raw?.generated),
    summary
  };
}

/** 把模型给的环节状态收敛到固定枚举；兼容"丢词""被吞""删掉"等近义说法 */
function normalizeChainState(raw, fallback = '无法判断') {
  const value = String(raw ?? '').trim();
  if (!value) return fallback;
  const exact = CHAIN_STATES.find(item => item === value);
  if (exact) return exact;
  // 语义归类：模型常用别的词表达同一件事
  if (/丢失|丢词|被吞|漏|删掉|删除|去掉|遗失|少/.test(value)) return '丢失';
  if (/多出|新增|多余|凭空|补出|添加/.test(value)) return '多出';
  if (/改写|改掉|改成|替换|变更|篡改/.test(value)) return '改写';
  if (/缺失|空槽|没有该项|未输出/.test(value)) return '缺失';
  if (/识别错|听错|同音|误识/.test(value)) return '疑似识别错误';
  if (/原文有误|口述本身错/.test(value)) return '原文有误';
  // ⑤端专用：医生在正式报告上做的最后改动（不是「不适用」，也不是链路缺陷）
  if (/正式报告改|医生改|手改|人工改|最后改|终末改/.test(value)) return '正式报告改动';
  if (/不适用|无此环节/.test(value)) return '不适用';
  if (/正确|无误|一致|保住了|照抄/.test(value)) return '正确';
  return fallback;
}

function normalizeRootCause(raw, seq) {
  const text = value => String(value ?? '').trim();
  const verdictRaw = text(raw?.verdict);
  const verdict = VERDICTS.find(item => item === verdictRaw)
    || VERDICTS.find(item => item.includes(verdictRaw) || verdictRaw.includes(item))
    || '无法判断';
  const chain = text(raw?.checkChain ?? raw?.chain ?? raw?.reasoning);
  if (!chain && !text(raw?.reason)) return null;
  return {
    seq: Number(raw?.seq) || seq,
    location: text(raw?.location ?? raw?.item ?? raw?.field),
    checkChain: chain,
    voiceSide: text(raw?.voiceSide),
    // 四环节逐项判定：口述原句 / 语音转写 / 场景一清洗 / 场景二生成 / 正式报告端
    transcribeState: normalizeChainState(raw?.transcribeState, '无法判断'),
    scene1State: normalizeChainState(raw?.scene1State),
    scene2State: normalizeChainState(raw?.scene2State),
    finalReportState: normalizeChainState(raw?.finalReportState, '不适用'),
    scene1: text(raw?.scene1),
    scene2: text(raw?.scene2),
    verdict,
    reason: text(raw?.reason)
  };
}

function normalizeRealIssue(raw) {
  const text = value => String(value ?? '').trim();
  const target = ISSUE_TARGETS.includes(text(raw?.target)) ? text(raw.target) : '无';
  const problem = text(raw?.problem ?? raw?.desc ?? raw?.description);
  if (!problem) return null;
  return {
    target,
    problem,
    evidence: text(raw?.evidence),
    suggestion: text(raw?.suggestion ?? raw?.fix)
  };
}

export function normalizeImportCase(raw) {
  const list = value => (Array.isArray(value) ? value : []);
  const differences = list(raw?.differences ?? raw?.diffs)
    .map((item, i) => normalizeDifference(item, i + 1)).filter(Boolean);
  const rootCauses = list(raw?.rootCauses ?? raw?.causes)
    .map((item, i) => normalizeRootCause(item, i + 1)).filter(Boolean);
  const realIssues = list(raw?.realIssues ?? raw?.issues)
    .map(normalizeRealIssue).filter(Boolean);
  return {
    rowNumber: Number(raw?.rowNumber),
    // 没显式给 consistent 时按"差别点为 0"推断，避免把有差别的案例标成一致
    consistent: raw?.consistent === true || (raw?.consistent !== false && !differences.length),
    differences,
    rootCauses,
    realIssues,
    summary: String(raw?.summary || '').trim()
  };
}

/**
 * 归一化文本用于「是不是同一个值」的比较：抹掉空白、标点、全半角。
 * 只服务判等，不参与展示。
 */
function comparableText(value) {
  return String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/[，。；：、,.;:!?！？（）()【】[\]"'“”‘’]/g, '')
    .replace(/[×xX＊]/g, '*')
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/**
 * 两侧取值是否「本来就是同一个值」。
 * 只在一侧为空时才可能有真差别（一边有一边没有）；两侧都非空且归一化后相同 → 假差别。
 */
function isSameValuePair(diff) {
  const gen = comparableText(diff?.generatedValue);
  const fin = comparableText(diff?.finalValue);
  if (!gen || !fin) return isBlank(diff?.generatedValue) && isBlank(diff?.finalValue);
  if (gen === fin) return true;
  // 同一段并列病灶常省略重复的「子宫」前缀（「子宫后壁肌层」↔「后壁肌层」），属正常省略。
  // 只在这一种固定搭配上放宽，避免把「子宫肌瘤」↔「肌瘤」这类也一起吞掉。
  const looseOrgan = text => text.replace(/子宫(?=(?:前壁|后壁|侧壁|宫底|下段|肌层))/g, '');
  return looseOrgan(gen) === looseOrgan(fin);
}

/**
 * 丢掉「两值相同」的假差别点，并把 rootCauses / realIssues 的 seq 重新对齐。
 *
 * 实测最强的一类错误：生成报告与正式报告**一字不差**，模型却因为「口述里没提到这一项」
 * 报出「场景二凭空补出〔某值〕」，把正确的案例判成错误。提示词已加硬门槛，
 * 但模型仍会漏过，所以在归一化这一层再拦一道，保证这类条目不会进入展示与导出。
 *
 * 返回 { case, dropped }；dropped 为被丢弃条数，便于测试与排查。
 */
export function dropNonDifferences(input) {
  const source = input || {};
  const differences = Array.isArray(source.differences) ? source.differences : [];
  const rootCauses = Array.isArray(source.rootCauses) ? source.rootCauses : [];
  const realIssues = Array.isArray(source.realIssues) ? source.realIssues : [];

  const keptDiffs = [];
  const remap = new Map();
  for (const diff of differences) {
    if (isSameValuePair(diff)) continue;
    const nextSeq = keptDiffs.length + 1;
    remap.set(Number(diff.seq), nextSeq);
    keptDiffs.push({ ...diff, seq: nextSeq });
  }
  const dropped = differences.length - keptDiffs.length;
  if (!dropped) return { case: source, dropped: 0 };

  const keptCauses = [];
  for (const cause of rootCauses) {
    const nextSeq = remap.get(Number(cause.seq));
    if (!nextSeq) continue;
    keptCauses.push({ ...cause, seq: nextSeq });
  }

  // realIssues 只能由「仍存在的场景一/场景二缺陷」支撑，按 target 顺序逐一配给留下的根因
  const slots = keptCauses
    .filter(cause => cause.verdict === '场景一缺陷' || cause.verdict === '场景二缺陷')
    .map(cause => (cause.verdict === '场景一缺陷' ? '场景一' : '场景二'));
  const keptIssues = [];
  for (const target of slots) {
    const hit = realIssues.find(issue => issue.target === target && !keptIssues.includes(issue));
    if (hit) keptIssues.push(hit);
  }

  return {
    case: {
      ...source,
      differences: keptDiffs,
      rootCauses: keptCauses,
      realIssues: keptIssues,
      consistent: keptDiffs.length === 0,
      summary: keptDiffs.length ? source.summary : '两份报告一致'
    },
    dropped
  };
}

/**
 * 容错解析：先整体 JSON.parse；失败时按 "cases" 数组扫描已闭合的对象抢救，
 * 被截断的案例丢弃（不把缺内容当成"无差别"）。
 */
export function parseImportAnalysis(raw) {
  const text = stripFences(raw);
  if (!text) return null;
  const direct = safeJson(text);
  if (direct && Array.isArray(direct.cases)) {
    return {
      cases: direct.cases.map(normalizeImportCase).filter(item => Number.isFinite(item.rowNumber)),
      complete: true
    };
  }
  const anchor = text.indexOf('"cases"');
  if (anchor < 0) return null;
  let i = text.indexOf('[', anchor);
  if (i < 0) return null;
  i += 1;
  const cases = [];
  while (i < text.length) {
    if (text[i] === ']') break;
    if (text[i] !== '{') { i += 1; continue; }
    const start = i;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (; i < text.length; i += 1) {
      const cur = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (cur === '\\') escaped = true;
        else if (cur === '"') inStr = false;
        continue;
      }
      if (cur === '"') inStr = true;
      else if (cur === '{') depth += 1;
      else if (cur === '}') {
        depth -= 1;
        if (depth === 0) { i += 1; break; }
      }
    }
    if (depth !== 0) break;
    const obj = safeJson(text.slice(start, i));
    if (obj) cases.push(normalizeImportCase(obj));
  }
  const valid = cases.filter(item => Number.isFinite(item.rowNumber));
  return valid.length ? { cases: valid, complete: false } : null;
}

/** 拼提示词（导出便于单测与页面预览）。focus 为空时就是默认单轮 */
export function buildImportPrompt(promptTemplate, cases, focus = '') {
  const body = focus ? `${cases}\n\n## 复核要求\n${focus}` : cases;
  return renderPrompt(promptTemplate || DEFAULT_IMPORT_COMPARE_PROMPT, { cases: body });
}

/** 第 2 轮起的补充要求：换个观察角度，避免同提示词同模型两轮完全复读 */
const ROUND_FOCUS = [
  '请换一个角度重新核对：先逐句切分两份报告的所见与结论，数清两边各有几句，'
    + '再专门找「一边有一边没有的整句」和「用词不完全一样的表述」，这些是最容易在上一轮被漏掉的。',
  '只做一件事：把两份结论的每一条诊断逐字比对，再把两份所见的每一个词逐字比对，'
    + '凡是字符不完全相同就记一条差别点，宁可多记几条可合并的，也不许漏。'
];

/**
 * 分析一批案例。模型漏写某行或输出被截断时拆半重试，最多两层。
 * 只负责"取回结果"，不写回 batch —— 多轮合并由上层做。
 * 返回 { results: Map<rowNumber, case>, uncovered, failure }
 */
async function analyzeBatch({ items, promptTemplate, focus, model, maxTokens, modelCaller, depth = 0 }) {
  const cases = items.map((item, index) => buildImportCaseBlock(item, index + 1)).join('\n\n');
  const prompt = buildImportPrompt(promptTemplate, cases, focus);

  let parsed = null;
  let failure = '';
  try {
    const result = await modelCaller(model, prompt, { maxTokens });
    if (!result?.ok) {
      failure = result?.error || '模型调用失败';
    } else {
      parsed = parseImportAnalysis(result.outputText);
      if (!parsed) failure = '模型返回内容无法解析为 JSON';
      else if (!parsed.complete) failure = '模型输出被截断';
    }
  } catch (error) {
    failure = error?.message || String(error);
  }

  if (!parsed) {
    if (items.length > 1 && depth < 2) {
      const mid = Math.ceil(items.length / 2);
      const left = await analyzeBatch({ items: items.slice(0, mid), promptTemplate, focus, model, maxTokens, modelCaller, depth: depth + 1 });
      const right = await analyzeBatch({ items: items.slice(mid), promptTemplate, focus, model, maxTokens, modelCaller, depth: depth + 1 });
      return {
        results: new Map([...left.results, ...right.results]),
        uncovered: [...left.uncovered, ...right.uncovered],
        failure: left.failure || right.failure || failure
      };
    }
    return { results: new Map(), uncovered: items, failure };
  }

  // 只认本批实际提交的行号，防止模型串行写错
  const byRow = new Map(items.map(item => [String(item.rowNumber), item]));
  const results = new Map();
  for (const result of parsed.cases) {
    const key = String(result.rowNumber);
    if (!byRow.has(key) || results.has(key)) continue;
    results.set(key, result);
  }

  // 行号对不上（模型写成 1/2/3 这类批内序号）：按提交顺序回填。
  // 只把「未被认领的结果」按顺序配给「还没匹配上的案例」，不会覆盖已正确匹配的行。
  let missing = items.filter(item => !results.has(String(item.rowNumber)));
  if (missing.length && parsed.cases.length >= items.length) {
    const unclaimed = parsed.cases.filter(result => !results.has(String(result.rowNumber)));
    for (let i = 0; i < missing.length && i < unclaimed.length; i += 1) {
      results.set(String(missing[i].rowNumber), { ...unclaimed[i], rowNumber: missing[i].rowNumber });
    }
    missing = items.filter(item => !results.has(String(item.rowNumber)));
  }

  if (missing.length && missing.length < items.length && depth < 2) {
    const retry = await analyzeBatch({ items: missing, promptTemplate, focus, model, maxTokens, modelCaller, depth: depth + 1 });
    return {
      results: new Map([...results, ...retry.results]),
      uncovered: retry.uncovered,
      failure: retry.uncovered.length ? (retry.failure || '模型未返回全部案例') : ''
    };
  }
  return {
    results,
    uncovered: missing,
    failure: missing.length ? (parsed.complete ? '模型未返回全部案例' : '模型输出被截断，漏掉的案例未能补齐') : ''
  };
}

// ============================== 多轮合并 ==============================
// 多轮独立跑完再取并集：每轮模型注意力落点不同，并集明显比单轮全。
// 合并时按「项」去重，同一项在多轮里的不同表述保留一份，缺的字段用后续轮补。

const PUNCT_RE = /[\s，,。.；;：:、（）()【】\[\]"'"'`·\-—_/\\|]/g;

function looseText(value) {
  return String(value || '').replace(PUNCT_RE, '').toLowerCase();
}

/** 两个 location 是否指向同一项 */
function sameLocation(a, b) {
  const left = looseText(a);
  const right = looseText(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.includes(right) || right.includes(left)) return true;
  // 项名常被模型写成"左侧弱回声尺寸" / "左侧弱回声的尺寸"，去掉量纲词后再比
  // 「段/条/处」也要去掉：同一处模型会写成「结论段第2条」和「结论第2条」，不去掉就配不上 → 重复计数
  const strip = text => text.replace(/尺寸|大小|数值|数量词|描述词|回声|写法|部分|项|段|条|处/g, '');
  const l2 = strip(left);
  const r2 = strip(right);
  if (l2 && r2) {
    if (l2 === r2) return true;
    if (l2.includes(r2) || r2.includes(l2)) return true;
  }
  return false;
}

/** 项名的"段"部分：如「结论段：生成报告多出整句」→「结论段」 */
function locationHead(value) {
  return looseText(String(value || '').split(/[：:（(]/)[0]);
}

/** 一侧的值是否等同于「没有」（空 与 （无）（空） 等价） */
function isBlankValue(value) {
  const text = looseText(value);
  return !text || text === '无' || text === '空';
}

/** 两侧取值是否指向同一处差异（互为子串也算：模型有时写全串、有时只写值） */
function sameValues(a, b) {
  const pair = (x, y) => {
    // 一边写「（无）」、另一边留空 —— 都是"那边没有"，必须当同一处，否则会拆成两条重复
    if (isBlankValue(x) || isBlankValue(y)) return isBlankValue(x) && isBlankValue(y);
    const left = looseText(x);
    const right = looseText(y);
    return left === right || left.includes(right) || right.includes(left);
  };
  return pair(a.generatedValue, b.generatedValue) && pair(a.finalValue, b.finalValue);
}

/**
 * 是否同一处差别点。三层判据，从严到宽：
 *   ① 项名对得上 + 取值对得上 → 同一处；
 *   ② 项名措辞不同（「结论段：生成报告多出整句」vs「结论段：目前子宫…占位」）
 *      但同属一段、且两侧取值一致 → 也是同一处。
 *   ③ 项名里一方写的是另一方取值的一部分（「子宫位置」vs「前位」，
 *      「宫腔内等回声」vs「宫腔内病灶回声/条目描述」）→ 也当同一处。
 * 实测：两轮对同一处差异的命名常不一致，光看项名会漏并，
 * 页面就会冒出两条几乎一样的结果（案例 5 的整句缺失与子宫位置都这样重复过）。
 */
function sameItem(a, b) {
  const valuesMatch = sameValues(a, b);
  if (!valuesMatch) return false;
  if (sameLocation(a.location, b.location)) return true;
  const headA = locationHead(a.location);
  const headB = locationHead(b.location);
  if (headA && headA === headB) return true;
  // ③ 一方项名是另一方取值/项名的子串：模型常把"值"直接当项名写
  const nameA = looseText(a.location);
  const nameB = looseText(b.location);
  const genA = looseText(a.generatedValue);
  const finA = looseText(a.finalValue);
  const genB = looseText(b.generatedValue);
  const finB = looseText(b.finalValue);
  const hit = (name, values) => Boolean(name) && values.some(value => value && (value.includes(name) || name.includes(value)) && Math.abs(value.length - name.length) <= 12);
  return hit(nameA, [genB, finB]) || hit(nameB, [genA, finA]);
}

function isBlank(value) {
  const text = String(value || '').trim();
  return !text || text === '（无）' || text === '（空）';
}

/**
 * 把同一案例的多轮结果合成一份。
 * differences：按项去重取并集，保留先出现的表述，空字段用后续轮补；
 * rootCauses：跟着 differences 的 seq 走，verdict 取"多数轮 + 更靠上游"；
 * realIssues：由合并后的 rootCauses 重建，保证与差别点一一对应、不重复。
 */
export function mergeImportCase(rounds = []) {
  // 先逐轮洗掉「生成值与正式值本来就相同」的假差别点，再合并。
  // 放在合并之前做，是为了让 seq 重排只影响这一轮内部，不影响跨轮配对。
  const list = rounds
    .filter(Boolean)
    .map(round => dropNonDifferences(round).case);
  if (!list.length) return null;
  // 注意：单轮也必须走下面的重建流程，不能直接 return list[0]。
  // 直接返回会绕过 realIssues 重建，把「口述错误 / 正式报告改动」这类不该算问题点的条目
  // 原样带进问题清单（mergeImportCase 是唯一入口，单轮分析同样会调到这里）。

  const merged = [];
  /** 每条 merged 差别点挂一到多条 rootCause（各轮各一份） */
  const causesBySeq = new Map();
  const roundSeen = [];

  for (const round of list) {
    const map = [];
    /** 同一轮里模型可能把同一处拆成两条，只允许给同一个 target 记一次「本轮判出」 */
    const seenThisRound = new Set();
    for (const diff of round.differences || []) {
      let target = merged.find(item => sameItem(item, diff));
      if (!target) {
        target = { ...diff, seq: merged.length + 1, rounds: 1 };
        merged.push(target);
        map[diff.seq] = target.seq;
        causesBySeq.set(target.seq, []);
        seenThisRound.add(target.seq);
      } else {
        if (!seenThisRound.has(target.seq)) {
          target.rounds = (target.rounds || 1) + 1;
          seenThisRound.add(target.seq);
        }
        if (isBlank(target.finalValue) && !isBlank(diff.finalValue)) target.finalValue = diff.finalValue;
        if (isBlank(target.generatedValue) && !isBlank(diff.generatedValue)) target.generatedValue = diff.generatedValue;
        // 项名保留更长的那条（信息更全），但不许把更短更准的顶掉
        if ((diff.location || '').length > (target.location || '').length) target.location = diff.location;
        if ((diff.summary || '').length > (target.summary || '').length) target.summary = diff.summary;
      }
      // 把这一轮对应的根因挂到合并后的 seq 上
      const cause = (round.rootCauses || []).find(item => Number(item.seq) === Number(diff.seq));
      if (cause) causesBySeq.get(target.seq)?.push({ ...cause, seq: target.seq });
      if (!map[diff.seq]) map[diff.seq] = target.seq;
    }
    roundSeen.push(map);
  }

  // verdict 取值优先级：能定责到场景一/场景二的优先（更可行动），
  // 其次「疑似语音识别错误」（指向语音模型，需人复核），再次口述/正式报告端，最后无法判断
  const VERDICT_PRIORITY = {
    场景一缺陷: 7, 场景二缺陷: 6, 疑似语音识别错误: 5,
    口述错误: 4, 正式报告改动: 3, 口述缺失: 2, 双方无问题: 1, 无法判断: 0
  };
  const rootCauses = [];
  for (const diff of merged) {
    const group = causesBySeq.get(diff.seq) || [];
    if (!group.length) {
      rootCauses.push({
        seq: diff.seq, location: diff.location, checkChain: '', voiceSide: '',
        transcribeState: '无法判断', scene1State: '无法判断', scene2State: '无法判断', finalReportState: '不适用',
        scene1: '', scene2: '', verdict: '无法判断', reason: '', rounds: 0
      });
      continue;
    }
    const best = [...group].sort((a, b) => (VERDICT_PRIORITY[b.verdict] ?? 0) - (VERDICT_PRIORITY[a.verdict] ?? 0))[0];
    const richest = [...group].sort((a, b) => (b.checkChain || '').length - (a.checkChain || '').length)[0];
    // 环节状态也取「最有信息量的那一轮」：优先跟 best 走，best 没给出就退到链条最长的那轮
    const pickState = key => {
      const fromBest = best[key];
      if (fromBest && fromBest !== '无法判断' && fromBest !== '不适用') return fromBest;
      const alt = group.map(item => item[key]).find(v => v && v !== '无法判断' && v !== '不适用');
      return alt || fromBest || '无法判断';
    };
    rootCauses.push({
      ...best,
      checkChain: best.checkChain || richest.checkChain || '',
      reason: best.reason || richest.reason || '',
      transcribeState: pickState('transcribeState'),
      scene1State: pickState('scene1State'),
      scene2State: pickState('scene2State'),
      finalReportState: pickState('finalReportState'),
      location: diff.location || best.location,
      veto: group.filter(item => item.verdict !== best.verdict).map(item => item.verdict),
      agree: group.filter(item => item.verdict === best.verdict).length,
      rounds: group.length
    });
  }

  // realIssues 由合并后的根因重建：只有场景一/场景二缺陷才算，一条差别点对应一条问题点。
  // 不能直接并各轮的 realIssues —— 两轮对同一处问题的写法不同，直接并会出一条重复的问题点；
  // 也不能只看 target 顺序取 —— 同一 target 下有多条时会错配。
  // 按「项名关键词是否出现在 problem 里」优先匹配，找不到再退到同 target 的任意一条。
  const pool = [];
  for (const round of list) {
    for (const issue of round.realIssues || []) {
      const key = `${issue.target}|${looseText(issue.problem)}`;
      if (!pool.some(item => `${item.target}|${looseText(item.problem)}` === key)) pool.push(issue);
    }
  }
  const usedIssue = new Set();
  const matchIssue = (cause, target) => {
    const candidates = pool.filter(issue => issue.target === target && !usedIssue.has(issue));
    if (!candidates.length) return null;
    const name = looseText(cause.location);
    // 项名（去掉「尺寸/回声/数量词」这类通用尾巴）出现在 problem 里 → 更可能是同一条
    const stem = name.replace(/尺寸|大小|数值|数量词|描述词|回声|写法|部分|项/g, '');
    const scored = candidates.map(issue => {
      const problem = looseText(issue.problem);
      let score = 0;
      if (stem && problem.includes(stem)) score += 2;
      if (name && problem.includes(name)) score += 3;
      return { issue, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0].score > 0 ? scored[0].issue : candidates[0];
  };

  const realIssues = [];
  for (const cause of rootCauses) {
    if (cause.verdict !== '场景一缺陷' && cause.verdict !== '场景二缺陷') continue;
    const target = cause.verdict === '场景一缺陷' ? '场景一' : '场景二';
    const match = matchIssue(cause, target);
    if (match) usedIssue.add(match);
    realIssues.push({
      target,
      problem: match ? match.problem : `${cause.location}：与正式报告不一致`,
      evidence: match ? match.evidence : (cause.checkChain || ''),
      suggestion: match ? match.suggestion : ''
    });
  }

  const summarySource = list.find(item => (item.summary || '').trim());
  const roundCount = list.length;
  // 各轮报出的差别点条数之和（反映模型一共"看到"了多少条，含重复）
  const diffCount = list.reduce((sum, round) => sum + (round.differences || []).length, 0);
  return {
    rowNumber: list[0].rowNumber,
    consistent: merged.length === 0,
    differences: merged,
    rootCauses,
    realIssues,
    summary: summarySource ? summarySource.summary : '',
    mergeInfo: {
      rounds: roundCount,
      rawDiffs: diffCount,
      mergedDiffs: merged.length,
      // 这一条只在部分轮次被判出 = 单轮不稳定项，值得人工复核
      unstable: merged.filter(item => (item.rounds || 1) < roundCount).map(item => item.location)
    }
  };
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * 分析一份导入记录。
 * 逐批分析、逐批落盘；只分析有内容的案例。
 *
 * rounds > 1 时每个案例跑多轮再取并集 —— 单轮清单式提示必漏（整句多/少、近义词增减最易漏），
 * 多轮独立跑能让模型把注意力落到不同位置，并集明显比单轮全。
 */
export async function analyzeImportBatch({
  dataDir,
  batch,
  modelId = '',
  batchSize = DEFAULT_IMPORT_BATCH_SIZE,
  rounds = DEFAULT_IMPORT_ROUNDS,
  promptTemplate = '',
  modelCaller = callModel,
  onProgress = null,
  shouldCancel = null,
  /** true = 断点续跑：跳过已经 completed 的案例，保留它们的结果，只补剩下的 */
  resume = false
}) {
  if (!batch) throw new Error('导入记录不存在');
  // 只分析可用案例：口述为空、或除口述外全空的行走不了比对
  const usableAll = (batch.cases || []).filter(item => isCompareImportCaseUsable(item));
  if (!usableAll.length) throw new Error('这份记录里没有可用案例（需本段口述 + 至少一列报告内容）');

  /**
   * 断点续跑时把已完成的案例排除在本次任务之外。
   * 全量重跑会清空所有旧结果（下面的 pending 重置），一旦中途被打断就得从头再来，
   * 而一次 50 例 × 2 轮要跑很久 —— 必须支持「只补没跑完的」。
   */
  const alreadyDone = resume
    ? usableAll.filter(item => item.analysis?.status === 'completed')
    : [];
  const cases = resume
    ? usableAll.filter(item => item.analysis?.status !== 'completed')
    : usableAll;
  if (!cases.length) {
    throw new Error(`全部 ${usableAll.length} 例都已完成，无需续跑；如需重新判定请用全量重跑`);
  }

  const models = await loadModels(dataDir);
  const model = pickImportModel(models, modelId);
  if (!model) throw new Error('没有可用模型，请先在「模型配置」中新增');

  /** 每处理完一条就检查一次是否被要求停止；停下时保留已完成的结果，不视为失败 */
  const cancelled = () => Boolean(shouldCancel && shouldCancel());

  const size = Math.max(1, Math.min(Math.floor(Number(batchSize)) || DEFAULT_IMPORT_BATCH_SIZE, 10));
  const roundsCount = Math.max(1, Math.min(Math.floor(Number(rounds)) || DEFAULT_IMPORT_ROUNDS, MAX_IMPORT_ROUNDS));
  const batches = chunk(cases, size);
  const maxTokens = Math.max(Number(model.maxTokens) || 0, MIN_TOKENS);
  const callModelWithTimeout = { ...model, timeoutMs: Math.max(CALL_TIMEOUT_MS, Number(model.timeoutMs) || 0) };

  /**
   * ⚠️ 只更新 batch.cases 里出现的那部分行，不覆盖整份批次。
   *
   * saveCompareImport 是 upsert（整份覆盖）。曾经踩过坑：验证脚本拿「只含 2 行的 batch 副本」
   * 调用本函数，落盘后把原本 50 例的批次覆盖成了 2 例。
   * 这里改成：写盘前先读回磁盘上的最新记录，只把这批涉及的 rowNumber 替换掉，其余原样保留，
   * 从而支持「部分案例重跑」而不破坏其他数据。
   */
  const touched = new Set(cases.map(item => String(item.rowNumber)));
  const readFresh = async () => {
    try {
      return await getCompareImport(dataDir, batch.id);
    } catch {
      return null;
    }
  };

  // 重跑时清空旧结果，避免把上一次的结论混进这一轮。
  // 续跑模式只重置本次要跑的那批，已完成的结果原样保留。
  for (const item of cases) item.analysis = { status: 'pending' };

  batch.analysis = {
    status: 'running',
    modelId: model.id,
    modelName: model.name,
    batchSize: size,
    rounds: roundsCount,
    currentRound: 1,
    totalBatches: batches.length,
    doneBatches: 0,
    failedBatches: 0,
    // 续跑时把已完成的数量计入总数，进度才不会从 0 重新开始
    analyzedCases: alreadyDone.length,
    resumedFrom: alreadyDone.length,
    // 这份记录一共多少可用案例（前端用「已完成/总数」而不是「本次批次」）
    totalCases: usableAll.length,
    failedRows: [],
    // 单次模型调用允许的最长等待，前端拿它来解释「为什么还没结果」
    callTimeoutMs: callModelWithTimeout.timeoutMs,
    currentItem: null,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    error: ''
  };

  const persist = async () => {
    batch.analysis.updatedAt = new Date().toISOString();
    if (!batch.id) {
      await saveCompareImport(dataDir, batch);
    } else {
      const fresh = (await readFresh()) || batch;
      const map = new Map((batch.cases || []).map(item => [String(item.rowNumber), item]));
      fresh.cases = (fresh.cases || []).map(item => map.get(String(item.rowNumber)) || item);
      // 磁盘上没出现过的行（理论上不会有）补进来
      const known = new Set(fresh.cases.map(item => String(item.rowNumber)));
      for (const item of batch.cases || []) {
        if (!known.has(String(item.rowNumber))) fresh.cases.push(item);
      }
      // 只有全量重跑（或断点续跑）时才改写批次级 analysis；
      // 单行补跑保留原有统计，避免总数突然变小。
      // 续跑虽然只碰剩余案例，但它的 analysis 统计是按全部案例算的，必须整体写回。
      const isFullRun = Boolean(resume)
        || fresh.cases.length === touched.size
        || (batch.cases || []).length === (fresh.cases || []).length;
      if (isFullRun) fresh.analysis = batch.analysis;
      else fresh.analysis = { ...(fresh.analysis || {}), ...batch.analysis, partialRun: true };
      batch.analysis = fresh.analysis;
      await saveCompareImport(dataDir, fresh);
    }
    if (onProgress) onProgress(batch.analysis);
  };
  await persist();

  for (let index = 0; index < batches.length; index += 1) {
    // 每条开始前检查一次是否被要求停止；已完成的批次结果已在上一轮落盘，不会丢
    if (cancelled()) {
      batch.analysis.cancelled = true;
      batch.analysis.cancelledAt = new Date().toISOString();
      break;
    }
    const group = batches[index];
    /**
     * 记录「当前正在跑哪一期、从什么时候开始」，并立刻落盘。
     * 这一条是给前端做「还活着」判断用的：模型单次调用可能挂到 300s 超时，
     * 期间如果没有心跳字段，界面就只剩「已完成 N 例」不变，看起来和卡死一模一样。
     */
    batch.analysis.currentItem = {
      row: group.map(item => item.rowNumber),
      round: batch.analysis.currentRound,
      startedAt: new Date().toISOString()
    };
    await persist();
    /** 每轮各一批结果，最后合并 */
    const roundResults = [];
    let lastFailure = '';
    for (let round = 0; round < roundsCount; round += 1) {
      if (cancelled()) {
        batch.analysis.cancelled = true;
        batch.analysis.cancelledAt = new Date().toISOString();
        break;
      }
      batch.analysis.currentRound = round + 1;
      batch.analysis.currentItem = { row: group.map(item => item.rowNumber), round: round + 1, startedAt: new Date().toISOString() };
      await persist();
      const outcome = await analyzeBatch({
        items: group,
        promptTemplate,
        focus: round > 0 ? (ROUND_FOCUS[round - 1] || ROUND_FOCUS[ROUND_FOCUS.length - 1]) : '',
        model: callModelWithTimeout,
        maxTokens,
        modelCaller
      });
      // 记下这一轮实际耗时，便于事后定位是「整体慢」还是「某一例卡住」
      batch.analysis.lastCallMs = Date.now() - Date.parse(batch.analysis.currentItem.startedAt);
      if (outcome.results.size) roundResults.push(outcome.results);
      if (outcome.failure) lastFailure = outcome.failure;
    }
    // 这一批因为中止而没跑完，不要把它记成失败
    if (batch.analysis.cancelled) break;

    // 按行号把各轮结果对齐后合并
    let applied = 0;
    for (const item of group) {
      const key = String(item.rowNumber);
      const perRound = roundResults
        .map(results => results.get(key))
        .filter(Boolean);
      if (!perRound.length) {
        item.analysis = { status: 'failed', error: lastFailure || '分析失败' };
        continue;
      }
      const merged = mergeImportCase(perRound);
      item.analysis = {
        status: 'completed',
        ...merged,
        rowNumber: item.rowNumber,
        modelName: model.name,
        analyzedAt: new Date().toISOString()
      };
      applied += 1;
    }

    const failedRows = group.filter(item => item.analysis?.status !== 'completed').map(item => item.rowNumber);
    if (failedRows.length) {
      batch.analysis.failedBatches += 1;
      batch.analysis.failedRows.push(...failedRows);
      if (!batch.analysis.error && lastFailure) batch.analysis.error = lastFailure;
    } else {
      batch.analysis.doneBatches += 1;
    }
    batch.analysis.analyzedCases += applied;
    batch.analysis.failedRows = [...new Set(batch.analysis.failedRows)];
    // 这一期已经落定，清掉进行中标记，避免前端一直显示「正在分析第 N 例」
    batch.analysis.currentItem = null;
    await persist();
  }

  // 被中止时不能算「失败」，已完成的部分保留
  if (batch.analysis.cancelled) {
    batch.analysis.status = 'cancelled';
    batch.analysis.finishedAt = new Date().toISOString();
    batch.analysis.error = '';
    batch.analysis.currentItem = null;
    await persist();
    return batch;
  }

  // analyzedCases 在续跑时是「已完成 + 本次新增」，所以要和全部可用案例比，
  // 不能和本次批次数量比 —— 否则续跑永远判不到 completed。
  const covered = (batch.cases || []).filter(item => item.analysis?.status === 'completed').length;
  batch.analysis.analyzedCases = covered;
  batch.analysis.status = covered === usableAll.length ? 'completed'
    : covered > 0 ? 'partial' : 'failed';
  batch.analysis.finishedAt = new Date().toISOString();
  batch.analysis.currentItem = null;
  if (batch.analysis.status === 'failed' && !batch.analysis.error) {
    batch.analysis.error = '全部批次都失败了，建议换一个模型后重试';
  }
  await persist();
  return batch;
}

/** 汇总：把所有案例的问题点按归属聚合，供页面顶部展示 */
export function summarizeImportAnalysis(cases = []) {
  const done = cases.filter(item => item.analysis?.status === 'completed');
  const counts = { 场景一: 0, 场景二: 0, 口述: 0, 无: 0 };
  const verdicts = Object.fromEntries(VERDICTS.map(key => [key, 0]));
  let withIssue = 0;
  for (const item of done) {
    const issues = item.analysis?.realIssues || [];
    if (issues.length) withIssue += 1;
    for (const issue of issues) {
      if (Object.hasOwn(counts, issue.target)) counts[issue.target] += 1;
    }
    for (const cause of item.analysis?.rootCauses || []) {
      if (Object.hasOwn(verdicts, cause.verdict)) verdicts[cause.verdict] += 1;
    }
  }
  return {
    analyzed: done.length,
    total: cases.length,
    casesWithIssue: withIssue,
    targetCount: counts,
    verdictCount: verdicts,
    diffCount: done.reduce((sum, item) => sum + (item.analysis?.differences?.length || 0), 0)
  };
}
