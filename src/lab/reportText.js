/**
 * 场景二（生成报告）结果的可读文本。
 *
 * 模型返回的是 JSON（{"findings": "...", "conclusion": "..."} 或院内 Copilot 的
 * findingsText / conclusionText；个别模型会返回 {"processed_text": "..."} 这类单字段），
 * 汇总表要按报告书写格式展示「超声所见 / 超声提示」两段，而不是把 JSON 原文甩给用户。
 *
 * 这里集中放解析与排版逻辑：后端在 API 返回前给每条结果补 scenario2ReportText，
 * 导出也用同一个函数，前端不再自己拼字符串。
 */

const FINDINGS_KEYS = ['findingsText', 'findings', 'findingText', '超声所见', '检查所见', '影像所见', '所见'];
const CONCLUSION_KEYS = ['conclusionText', 'conclusion', '超声提示', '检查结论', '影像结论', '提示', '结论'];
// 单字段兜底：模型有时只给一段完整文本（场景一风格 or 报告全文），仍然要拆成所见/提示
const TEXT_KEYS = ['processed_text', 'processedText', 'text', 'report', 'reportText', 'content', '内容'];

const FINDINGS_HEADING = '超声所见|影像所见|内镜所见|检查所见|检查描述';
const CONCLUSION_HEADING = '超声提示|影像结论|内镜诊断|检查结论|超声结论|检查提示|提示|结论|诊断';

function stripCodeFence(value) {
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return fence ? fence[1].trim() : value;
}

function tryJsonObject(value) {
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // 不是 JSON，按纯文本处理
  }
  return null;
}

function pickKey(obj, keys) {
  for (const key of keys) {
    if (Object.hasOwn(obj, key) && obj[key] != null) {
      const text = String(obj[key]).trim();
      if (text) return text;
    }
  }
  return '';
}

/** 去掉内容开头的标题前缀，如「超声所见:」「超声提示：」（冒号必须在，否则会误切正常文本） */
function stripHeading(text, pattern) {
  return String(text || '')
    .replace(new RegExp(`^\\s*(?:${pattern})\\s*[:：]\\s*`), '')
    .trim();
}

/** 把一整段报告文本按「超声提示：」切成所见与提示两段 */
function splitFindingsConclusion(text) {
  const raw = String(text || '').trim();
  if (!raw) return { findings: '', conclusion: '' };
  // 标题可以顶行出现，也可以跟在句号后面（模型常写成「…。超声提示：…」）。
  // 用后行断言把句末标点留在「所见」里，不一起吃掉。
  const conclusionRe = new RegExp(`(?<![^\\n。；;！!？?])[ \\t]*(?:${CONCLUSION_HEADING})\\s*[:：]\\s*`, 'g');
  let cut = -1;
  let cutEnd = 0;
  let match;
  // 结论一般在末尾，取最后一次出现，避免正文里出现「提示：」被误切
  while ((match = conclusionRe.exec(raw)) !== null) {
    cut = match.index;
    cutEnd = match.index + match[0].length;
  }
  const findings = stripHeading(cut >= 0 ? raw.slice(0, cut) : raw, FINDINGS_HEADING);
  const conclusion = cut >= 0 ? stripHeading(raw.slice(cutEnd), CONCLUSION_HEADING) : '';
  return { findings, conclusion };
}

/**
 * 从场景二原始输出里提取「超声所见 / 超声提示」。
 * 覆盖三种返回形态：标准双字段 JSON、单字段文本 JSON、纯文本。
 */
export function extractReportParts(raw) {
  const value = String(raw || '').trim();
  if (!value) return { findings: '', conclusion: '' };
  const candidate = stripCodeFence(value);
  const obj = tryJsonObject(candidate);
  if (obj) {
    const findings = pickKey(obj, FINDINGS_KEYS);
    const conclusion = pickKey(obj, CONCLUSION_KEYS);
    if (findings || conclusion) {
      return {
        findings: stripHeading(findings, FINDINGS_HEADING),
        conclusion: stripHeading(conclusion, CONCLUSION_HEADING)
      };
    }
    const single = pickKey(obj, TEXT_KEYS)
      // 未知字段名的 JSON：把所有字符串值拼起来，避免把 {"xx":"..."} 原样显示给用户
      || Object.values(obj)
        .filter(item => typeof item === 'string' || typeof item === 'number')
        .map(item => String(item))
        .join('\n');
    if (single) return splitFindingsConclusion(single);
  }
  return splitFindingsConclusion(candidate);
}

/**
 * 科室默认正常结论。妇科超声（子宫卵泡等模板）在没有任何阳性结论时使用这一句，
 * 与提示词场景二「第2步」的默认口径一致。
 */
export const DEFAULT_NORMAL_CONCLUSION = '目前子宫及双卵巢未见明显异常占位。';

/**
 * 机械清理：`双卵巢…小卵泡` 这类「多卵泡句」被模型凭先验凭空生成。
 *
 * 背景（2026-11-25 子宫卵泡闭环实测）：该句在本院模板里是默认结论，模型对它有极强先验。
 * 即使提示词反复强调“只在口述逐字念过时才写”，29 例里仍有 6 例（R8/R10/R14/R21/R22/R24）
 * 在医生完全没念的情况下自行写出，且**与正常句叠加**。单纯加规则压不住——
 * 同一批提示词里该句出现次数越多，生成率越高（提及 22 次时 6/29 例，提及 3 次时仍 6/29 例）。
 *
 * 因此改为程序兜底：只有 voice（原始口述）里逐字出现「双卵巢」+「小卵泡」时，
 * conclusion 才允许保留这类行；否则整行删除。这是“删除绝不可能是对的输出”，
 * 与提示词里「双卵巢见多个小卵泡只认逐字」的口径完全一致。
 *
 * @param {string} conclusion 结论正文
 * @param {string} voice 原始口述（场景二的 voiceInfo 或原始语音文本）
 */
export function stripUnvoicedMultiFollicleConclusion(conclusion, voice) {
  const c = String(conclusion || '');
  const v = String(voice || '');
  if (!c) return c;
  // 口述逐字念过「双卵巢」或「双侧卵巢」+「小卵泡」→ 涉及双卵巢的这类行全部放行
  // （2026-11-25 A训练集 R14/R18：医生说「双侧卵巢内见小卵泡」，旧版只认「双卵巢」误删了正确结论）
  const voicedBoth = /双(侧)?卵巢/.test(v) && v.includes('小卵泡');
  const kept = c
    .split('\n')
    .filter((line) => {
      const t = line.replace(/\s+/g, '');
      if (!/小卵泡/.test(t)) return true;         // 不含「小卵泡」的行一律保留
      if (voicedBoth && /双(侧)?卵巢/.test(t)) return true; // 双卵巢类且口述念过 → 保留
      // 单侧型：「右卵巢见多个小卵泡」「左侧卵巢内多个小卵泡」等
      const m = t.match(/(双|左|右|左侧|右侧)?(?:侧)?卵巢(?:内|表面)?(?:见)?(?:多个|数个|较多)?小卵泡/);
      if (!m) return true;
      const side = m[1] || '';
      if (!side) return true;                      // 判不出侧别，保守保留
      if (side === '双') return false;             // 双卵巢型但口述没念过 → 删
      // 单侧型：口述里必须同时出现该侧字 + 小卵泡
      const sideKey = side.startsWith('左') ? ['左卵巢', '左侧卵巢', '左侧'] : ['右卵巢', '右侧卵巢', '右侧'];
      const voiced = sideKey.some((k) => v.includes(k)) && v.includes('小卵泡');
      return voiced;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // 删空后必须补回科室默认正常句，否则上屏就是「超声提示：」下面一片空白
  if (kept) return kept;
  return DEFAULT_NORMAL_CONCLUSION;
}

/**
 * 机械清理：模型偶尔把结论通道的交接键 `超声提示：正文` 当成附加所见，
 * 误抄到 findings 末尾，导致上屏时结论块重复出现。
 *
 * 只删「以超声提示：开头、且冒号后正文已在 conclusion 中出现」的整行——
 * 正文既已进结论，这行就是纯重复；正文不在结论里则保留，避免误删真实所见。
 */
export function stripDuplicatedConclusionInFindings(findings, conclusion) {
  const f = String(findings || '');
  const c = String(conclusion || '');
  if (!f || !c) return f;
  const norm = (s) => String(s || '').replace(/\s+/g, '');
  const cn = norm(c);
  return f.split('\n').filter((line) => {
    const m = line.match(/^\s*超声提示\s*[:：]\s*(.+)$/);
    if (!m) return true; // 不含键名上屏的行，一律保留
    const body = norm(m[1]);
    // 正文已在结论里 → 这行是误抄的重复块，删掉
    return !(body && cn.includes(body));
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 机械清理：胚芽长度为空时整条胚芽描述删除。
 * 模型偶尔在无胚芽长度时为了挂住「血流见／心管搏动(+)」而写出
 * `胚芽(CRL)长度：mm，胚芽内彩色血流见，原始心管搏动(+)` 这类空壳行。
 * 规则见早孕场景二「4.3 胚芽」：没有长度就没有胚芽行，搏动不得脱离长度单独成行。
 */
export function stripEmptyCrlLine(findings) {
  const f = String(findings || '');
  if (!f) return f;
  const out = [];
  for (const line of f.split('\n')) {
    // 该行含胚芽长度字段但长度为空的槽位
    const hasEmptyCrl = /(胚芽\s*(?:\(\s*CRL\s*\))?\s*(?:长度)?|头臀长)\s*[:：]?\s*mm/.test(line);
    if (!hasEmptyCrl) { out.push(line); continue; }
    // 情形 A：胚芽整段独占一行 → 整行删除
    const onlyCrl = /^\s*(?:[，,。;；]\s*)?(?:胚芽|头臀长)[^。\n]*?(?:\d+周\d+天)?\s*[。]?\s*$/.test(line);
    if (onlyCrl) continue;
    // 情形 B：胚芽片段挂在别的行（如胚囊行）末尾 → 只切掉胚芽片段，保留前面的真实所见
    const kept = line
      .replace(/[，,]?\s*(?:胚芽\s*(?:\(\s*CRL\s*\))?\s*(?:长度)?|头臀长)\s*[:：]?\s*mm[^。\n]*/g, '')
      .replace(/[，,]\s*[。]/g, '。')
      .replace(/[，,]{2,}/g, '，')
      .replace(/[，,]\s*$/, '。');
    if (kept.replace(/[\s。；;，,]/g, '')) out.push(kept);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 机械清理：卵巢外侧的影像所见被换成结论诊断词。
 * 上游给出「右卵巢外侧无回声：A mm」时，模型偶尔在 findings 写成
 * 「右侧囊块：直径A mm」——把 conclusion 的「囊块」搬到所见，影像词丢失。
 * 规则见早孕场景二 4.4-11：卵巢外侧独立行只写「外侧无回声直径：Xmm」，不带诊断词。
 * 只在该行除尺寸外不含任何真正回声词时才改写，避免误伤医生真的报了囊块的情况。
 */
export function stripDiagnosisWordInAdnexalFinding(findings) {
  const f = String(findings || '');
  if (!f) return f;
  const ECHO = /(无回声|弱回声|低回声|中低回声|中高回声|强回声|混合回声)/;
  return f
    .split('\n')
    .map((line) => {
      const m = line.match(/^(\s*)(右|左)侧囊块\s*[:：]\s*(.+)$/);
      if (!m) return line;
      const body = m[3];
      if (ECHO.test(body)) return line; // 本身带回声词，是真实所见，不动
      return `${m[1]}外侧无回声${body}`;
    })
    .join('\n');
}

/**
 * 机械清理：妇科超声（子宫卵泡等）空槽上屏。
 * 上游口述漏值或场景一没取到时，场景二偶尔把「字段名 + 单位」直接写出来，
 * 例如 `宫颈长度:mm`、`内膜厚度mm`、`卵泡大小：`——上屏就是空壳，医生必须手删。
 *
 * 与早孕 stripEmptyCrlLine 同一思路，但覆盖子宫卵泡模板的整套槽位名。
 * 分两种情形：
 *   A. 该槽位是所在句子的独立分句（前后的逗号/句号即边界）→ 连同前导逗号整段删；
 *   B. 槽位后面紧跟真实内容（罕见，说明只是缺冒号）→ 不动，交给模型层。
 * 只匹配「槽位名 + 可选冒号 + 单位/空」且中间**没有任何数字**的形态，
 * 因此不会误伤 `宫颈长度:27mm` 这类有值的字段。
 */
export function stripEmptyGyneSlot(findings) {
  const f = String(findings || '');
  if (!f) return f;
  // 槽位名清单（子宫卵泡模板）：**长的名字必须排在短的前面**，
  // 否则「余卵泡大小」会被「卵泡大小」先匹配、残留一个「余」字。
  const SLOT = [
    '余卵泡大小', '宫颈长度数值', '卵泡大小', '卵泡直径', '宫颈长度',
    '内膜厚度', '内膜单层', '宫腔分离', '卵泡数量',
    '子宫大小', '左右径', '前后径', '长径',
  ];
  return f
    .split('\n')
    .map((line) => {
      let out = line;
      // 逐次删除「不含数字」的槽位空壳
      for (let i = 0; i < 6; i += 1) {
        const re = new RegExp(
          `[，,;；]?\\s*(?:${SLOT.join('|')})\\s*[:：]?\\s*(?:mm)?(?=[。;；，,]|$)`,
          'g',
        );
        const next = out.replace(re, '');
        if (next === out) break;
        out = next;
      }
      // 清理删除后残留的连续标点与行首/行末标点
      out = out
        .replace(/[，,]{2,}/g, '，')
        .replace(/[；;]{2,}/g, '；')
        .replace(/^[，,;；。]\s*/, '')
        .replace(/[，,;；]\s*(?=。)/g, '');
      // 若该行除了「【标题】」外已无实质内容，整行删除（避免留下空标题行）
      const bare = out.replace(/[【】\s。.;；，,]/g, '');
      if (!bare) return '';
      return out;
    })
    .filter((line) => line !== '')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按报告书写格式排版：超声所见 / 超声提示 两段 */
export function formatReportText(parts) {
  const rawFindings = String(parts?.findings || '').trim();
  let conclusion = String(parts?.conclusion || '').trim();
  // 有多卵泡句兜底：口述没念过「双卵巢…小卵泡」就删掉该行（传了 voice 才生效）
  if (parts?.voice != null) conclusion = stripUnvoicedMultiFollicleConclusion(conclusion, parts.voice);
  const findings = stripEmptyGyneSlot(
    stripDiagnosisWordInAdnexalFinding(
      stripEmptyCrlLine(stripDuplicatedConclusionInFindings(rawFindings, conclusion))
    )
  );
  if (!findings && !conclusion) return '';
  if (findings && conclusion) return `超声所见：\n${findings}\n\n超声提示：\n${conclusion}`;
  if (findings) return `超声所见：\n${findings}`;
  return `超声提示：\n${conclusion}`;
}

/**
 * 一条结果的可读报告文本。
 * 优先用跑批时解析好的 findings/conclusion，解析不到再从原始输出里兜底提取。
 * voice 取原始口述（voiceText / scenario1Input / 本段口述），用于多卵泡句兜底。
 */
export function scenario2ReportText(item) {
  if (!item) return '';
  const findings = String(item.scenario2Findings || '').trim();
  const conclusion = String(item.scenario2Conclusion || '').trim();
  const voice = item.voiceText ?? item.scenario1Input ?? item.voice ?? null;
  const extra = voice == null ? {} : { voice };
  if (findings || conclusion) return formatReportText({ findings, conclusion, ...extra });
  return formatReportText({ ...extractReportParts(item.scenario2Output), ...extra });
}

/** 给任务的每条结果补上 scenario2ReportText（只补内存副本，不落盘） */
export function decorateRunResults(run) {
  if (!run || !Array.isArray(run.results)) return run;
  run.results = run.results.map(item => ({ ...item, scenario2ReportText: scenario2ReportText(item) }));
  return run;
}
