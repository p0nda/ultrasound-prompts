/**
 * 规则化对比归类引擎。
 *
 * 对比基准与职责划分：
 *   - 场景一（语音转文字修正）：原始口述 → processed_text
 *       检查：数值是否丢失、是否编造原文没有的数值、关键锚点是否丢失
 *   - 场景二（生成报告）：processed_text + 模板 → findings/conclusion
 *       检查：processed_text 里的信息是否写进报告、是否编造、格式是否合规、
 *             与院内正确报告的字段是否一致
 *
 * 归类原则：先看 processed_text 是否正确，再判断问题归属于哪个场景。
 */

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_SEQ_RE = /[零一二三四五六七八九十两]{2,}/g;

/**
 * 关键锚点及其常见语音变体。
 * 口述里命中任一变体、而清洗结果里没有标准词时，判定为锚点丢失。
 * 提示/结论/诊断属于引导词，合并与规范化是正常行为，不纳入锚点检查。
 */
const ANCHORS = [
  { name: '子宫', alt: ['子宫', '自宫', '子公'] },
  { name: '内膜', alt: ['内膜', '内蒙', '内摸'] },
  { name: '宫颈', alt: ['宫颈', '宫紧', '工颈', '宫径'] },
  { name: '卵巢', alt: ['卵巢', '卵槽', '卵曹', '暖巢', '乱巢'] },
  { name: '附件', alt: ['附件', '附近', '付件'] },
  { name: '盆腔', alt: ['盆腔', '盆墙', '盆强'] },
  { name: '后陷凹', alt: ['后陷凹', '后线凹'] },
  { name: 'IUD', alt: ['IUD', '爱优滴', 'uid', 'yud', 'iud', '环'] },
  { name: '肌瘤', alt: ['肌瘤', '机留', '肌留', '机瘤'] },
  { name: '宫腔', alt: ['宫腔', '宫强'] },
  { name: '颈管', alt: ['颈管', '井管'] },
  { name: '结节', alt: ['结节', '阶节'] }
];

/** 把中文数字串按医生口述习惯还原成数值数组 */
export function parseChineseSequence(seq) {
  const chars = [...String(seq || '')];
  const out = [];
  let buffer = [];
  const flush = () => {
    while (buffer.length >= 2) {
      out.push(buffer.shift() * 10 + buffer.shift());
    }
    if (buffer.length === 1) out.push(buffer.shift());
  };
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === '十') {
      const tens = buffer.length ? buffer.shift() : 1;
      let ones = 0;
      const next = chars[i + 1];
      if (next && CN_DIGIT[next] !== undefined) {
        ones = CN_DIGIT[next];
        i += 1;
      }
      flush();
      out.push(tens * 10 + ones);
    } else {
      const digit = CN_DIGIT[ch];
      if (digit === undefined) continue;
      buffer.push(digit);
      if (buffer.length === 2) {
        out.push(buffer[0] * 10 + buffer[1]);
        buffer = [];
      }
    }
  }
  flush();
  return out;
}

/**
 * 单字中文数字的「测量语境词」：度量词 + 部位锚点（**含谐音写法**）。
 *
 * 为什么必须带谐音：口述里常写「内蒙九毫米」（内膜九毫米），若语境词只有「内膜」，
 * 这个 9 抽不出来，会导致场景二误报「信息遗漏」。所以直接从 ANCHORS 的 alt 里取所有
 * 纯中文别名（内蒙/宫紧/卵槽/子公/后线凹…），并按长度降序排列避免「长度」被「长」抢先匹配。
 */
const MEASURE_CONTEXT_ALT = [
  '大小', '长度', '厚度', '直径', '单层', '分离', '中断', '扩张', '陷凹',
  '厚', '长', '宽', '径', '约', '凹',
  ...ANCHORS.flatMap(anchor => anchor.alt).filter(alias => /^[\u4e00-\u9fa5]+$/.test(alias))
]
  .filter((word, index, all) => all.indexOf(word) === index)
  .sort((a, b) => b.length - a.length)
  .join('|');

// 末尾的否定前瞻：数字后面若还跟着中文数字（如「宫紧二六」「前后径四十」），
// 说明它是多位数的一部分，交给 CN_SEQ_RE 处理，这里不再重复抽取，
// 否则会把 26 拆出多余的 2、把 40 拆出多余的 4，反过来造成假的「信息遗漏」。
const CN_SINGLE_MEASURE_RE = new RegExp(
  `(?:${MEASURE_CONTEXT_ALT})\\s*([零一二三四五六七八九十两])(?![零一二三四五六七八九十两])`,
  'g'
);

/** 从文本抽取所有测量数值（阿拉伯 + 中文数字还原） */
export function extractNumberTokens(text) {
  const raw = String(text || '').replace(/[×xX]/g, '*');
  const tokens = [];
  for (const m of raw.matchAll(/\d+(?:\.\d+)?/g)) {
    const value = Number(m[0]);
    if (Number.isFinite(value)) tokens.push(value);
  }
  for (const m of raw.matchAll(CN_SEQ_RE)) {
    tokens.push(...parseChineseSequence(m[0]));
  }
  // 单字中文数字，仅在测量语境下提取（厚五 / 内蒙九 / 后陷凹十 等）
  for (const m of raw.matchAll(CN_SINGLE_MEASURE_RE)) {
    // 「十」不在 CN_DIGIT 表里（它只在多位数中当前缀），单说一个「十」就是 10
    if (m[1] === '十') {
      tokens.push(10);
      continue;
    }
    const digit = CN_DIGIT[m[1]];
    if (digit !== undefined) tokens.push(digit);
  }
  return tokens;
}

function tryParseStructuredStage1(text) {
  const s = String(text || '').trim();
  if (!s.startsWith('{')) return null;
  try {
    const obj = JSON.parse(s);
    if (obj && typeof obj === 'object' && !Array.isArray(obj) && (obj.schema_version || (obj.uterus && obj.adnexa))) {
      return obj;
    }
  } catch {
    return null;
  }
  return null;
}

function collectStructuredJsonValues(node, keyPath = '', nums = [], textChunks = []) {
  if (node == null) return;
  if (typeof node === 'number') {
    if (Number.isFinite(node)) nums.push(node);
    return;
  }
  if (typeof node === 'string') {
    if (keyPath === 'schema_version') return;
    textChunks.push(node);
    for (const n of extractNumberTokens(node)) nums.push(n);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectStructuredJsonValues(item, keyPath, nums, textChunks);
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      collectStructuredJsonValues(v, k, nums, textChunks);
    }
  }
}

function extractStage1NumbersAndText(processedText) {
  const structured = tryParseStructuredStage1(processedText);
  if (!structured) {
    return {
      nums: uniqNumbers(extractNumberTokens(processedText)),
      normText: normalizeText(processedText),
      structured
    };
  }
  const nums = [];
  const chunks = [];
  collectStructuredJsonValues(structured, '', nums, chunks);
  if (structured.uterus && (structured.uterus.size_mm || structured.uterus.position || structured.uterus.morphology || structured.uterus.echogenicity)) {
    chunks.push('子宫');
  }
  if (structured.endometrium && (structured.endometrium.thickness_mm != null || structured.endometrium.single_layer_mm != null || structured.endometrium.echogenicity)) {
    chunks.push('内膜');
  }
  if (structured.cervix && (structured.cervix.length_mm != null || (structured.cervix.notes || []).length)) {
    chunks.push('宫颈');
  }
  if (structured.iud && structured.iud.status != null) {
    chunks.push('IUD');
  }
  if (structured.adnexa?.right?.ovary || structured.adnexa?.left?.ovary) {
    chunks.push('卵巢');
  }
  if ((structured.adnexa?.right?.adnexal_lesions || []).length || (structured.adnexa?.left?.adnexal_lesions || []).length) {
    chunks.push('附件');
  }
  if (structured.pelvic_fluid && (structured.pelvic_fluid.posterior_mm != null || structured.pelvic_fluid.anterior_mm != null || structured.pelvic_fluid.status)) {
    chunks.push('盆腔');
    if (structured.pelvic_fluid.posterior_mm != null) chunks.push('后陷凹');
  }
  return {
    nums: uniqNumbers(nums),
    normText: normalizeText(chunks.join(' ')),
    structured
  };
}

function uniqNumbers(list) {
  return [...new Set(list.filter(n => Number.isFinite(n) && n > 0))];
}

/** 字段名的中文说明，用于把「占位描述」这类术语翻译成医生看得懂的话 */
export const FIELD_LABELS = {
  子宫大小: '子宫大小（长径/左右径/前后径）',
  '子宫/占位尺寸': '子宫或占位尺寸',
  内膜厚度: '内膜厚度',
  宫颈长度: '宫颈长度',
  宫内IUD: '宫内节育器（IUD）',
  左卵巢: '左侧卵巢',
  右卵巢: '右侧卵巢',
  左附件: '左侧附件（弱回声/囊块）',
  右附件: '右侧附件（弱回声/囊块）',
  占位描述: '肌层低回声区（占位）描述',
  盆腔: '盆腔积液'
};

/** 取字段中文说明，未知字段直接显示原名 */
export function fieldLabel(key) {
  return FIELD_LABELS[key] || String(key || '');
}

/** 抽取报告的字段化关键信息，用于可读的差异展示 */
export function extractReportFields(text) {
  const t = String(text || '').replace(/\s+/g, '').replace(/[×x]/g, '*');
  const fields = {};

  const uterine = t.match(/长径(\d+(?:\.\d+)?)mm[，,]?左右径(\d+(?:\.\d+)?)mm[，,]?前后径(\d+(?:\.\d+)?)mm/);
  if (uterine) {
    fields['子宫大小'] = `长径${uterine[1]}mm，左右径${uterine[2]}mm，前后径${uterine[3]}mm`;
  } else {
    const triple = t.match(/(\d+(?:\.\d+)?)\*(\d+(?:\.\d+)?)\*(\d+(?:\.\d+)?)mm/);
    if (triple) fields['子宫/占位尺寸'] = `${triple[1]}*${triple[2]}*${triple[3]}mm`;
  }

  const endometrium = t.match(/内膜(?:厚度)?(?:约|厚)?(\d+(?:\.\d+)?)mm/);
  if (endometrium) fields['内膜厚度'] = `${endometrium[1]}mm`;

  const cervix = t.match(/宫颈(?:长度|长)?(?:约)?[：:]?(\d+(?:\.\d+)?)mm/);
  if (cervix) fields['宫颈长度'] = `${cervix[1]}mm`;

  const iud = t.match(/宫内IUD[：:]?(有|无)/);
  if (iud) fields['宫内IUD'] = iud[1];

  // 卵巢按侧别提取「大小数值」，避免左右顺序不同、或与相邻字段粘连导致误判
  for (const side of ['左', '右']) {
    const value = extractOvarySize(t, side);
    if (value) fields[`${side}卵巢`] = value;
  }

  // 附件按侧别提取尺寸（院内常写「右侧弱回声：大小 75*65*55mm」，模型常写「右侧附件弱回声：75*65*55mm」）
  for (const side of ['左', '右']) {
    const value = extractAdnexaSize(t, side);
    if (value) fields[`${side}附件`] = value;
  }

  // 占位（低回声区）描述：prefix 必须不含数字/字母/冒号/括号，
  // 否则会把上一行的尾巴（如「宫颈长度41mm」→「1mm」）粘连进来，导致差异对比失真；
  // 值部分遇到下一处冒号或章节标题（超声提示等）即停止。
  const fibroids = [
    ...t.matchAll(/[^。；;，,、：:【】\nA-Za-z0-9]{0,14}?[低弱等无]回声区[：:][^。；;，,：:【】\n]{1,24}/g)
  ]
    .map(m => m[0].trim().replace(/(?:超声提示|影像提示|检查提示|超声结论|检查结论|内镜诊断|提示|结论|诊断|经阴道|经腹部|【).*$/, '').trim())
    .filter(Boolean);
  if (fibroids.length) fields['占位描述'] = fibroids.join('；');

  const fluid = t.match(/盆腔(?:积液)?[】\]]?[：:]?([^。；;，,【】\]\n]{0,15})/);
  if (fluid) fields['盆腔'] = `盆腔${fluid[1]}`;

  return fields;
}

/**
 * 提取单侧卵巢的大小。
 * 注意：传入文本已去除空白，因此换行不能作为边界，必须用「。；，【】」等显式分隔符。
 */
function extractOvarySize(t, side) {
  // 只比较可量化的尺寸；「形态大小回声正常」这类纯文字描述随机写法差异大，
  // 强行比较只会产生看不懂的误报，故不纳入。
  // 间隔里排除「卵/巢」，避免「右卵巢…左卵巢：大小22mm」被跨侧错配。
  const sized = t.match(new RegExp(`${side}侧?卵巢[^。；;，,【】\\n卵巢]{0,12}?([\\d.]+(?:\\*[\\d.]+){1,2})mm`));
  return sized ? `${side}卵巢：${sized[1]}mm` : '';
}

/**
 * 提取单侧附件的尺寸（弱回声/囊块等）。
 * 只取到尺寸数值为止，避免「右侧弱回声」与「右侧附件弱回声」的写法差异造成误判。
 */
function extractAdnexaSize(t, side) {
  // 关键词与尺寸之间只允许「区?：大小」这类固定间隔，避免跨到另一侧卵巢/附件的数值上。
  const match = t.match(
    new RegExp(`${side}侧(?:附件)?(?:弱回声|低回声|无回声|囊性结构|囊块|囊性)区?[：:]?(?:大小)?([\\d.]+(?:\\*[\\d.]+){1,2})mm`)
  );
  return match ? `${side}附件：${match[1]}mm` : '';
}

/** 从 findings+conclusion 文本里切出结论段（提示/结论/诊断之后的内容） */
export function splitFindingsConclusion(text) {
  const raw = String(text || '');
  const match = raw.match(/(?:超声提示|提示|结论|诊断)[：:]?\s*([\s\S]*)$/);
  if (!match) return { findings: raw.trim(), conclusion: '' };
  return {
    findings: raw.slice(0, match.index).trim(),
    conclusion: match[1].trim()
  };
}

/**
 * 比较一条样例，返回问题列表（带 scope 归类）。
 */
export function compareCase({
  originalVoice = '',
  finalReport = '',
  processedText = '',
  scenario1Status = '成功',
  scenario1Error = '',
  scenario2Text = '',
  scenario2Status = '成功',
  scenario2Error = ''
}) {
  const issues = [];

  // ---------- 场景一：原始口述 → processed_text ----------
  if (scenario1Status !== '成功') {
    issues.push(issue({
      scope: '场景一', type: '调用失败', severity: '高',
      description: '第一步「语音转文字修正」没有跑成功，这条样例无法继续比较。',
      expected: '应能正常返回清洗后的口述文本',
      actual: `调用报错：${scenario1Error || '未知错误'}`,
      fix: '检查「场景一」用的模型地址、密钥是否正常；确认提示词没有触发模型的安全拦截。'
    }));
  } else if (!String(processedText || '').trim()) {
    issues.push(issue({
      scope: '场景一', type: '输出为空', severity: '高',
      description: '第一步「语音转文字修正」返回的是空文本，导致第二步无内容可生成报告。',
      expected: '应输出清洗、修正后的口述文本',
      actual: '（空）',
      fix: '检查这段口述是否被当成纯噪声丢掉；若口述有内容，需放宽提示词中「只有明确内容才输出」之类的限制。'
    }));
  } else {
    const s1Extracted = extractStage1NumbersAndText(processedText);
    const voiceNums = uniqNumbers(extractNumberTokens(originalVoice));
    const procNums = s1Extracted.nums;
    const truthNums = uniqNumbers(extractNumberTokens(finalReport));

    for (const n of voiceNums) {
      if (!procNums.includes(n) && truthNums.includes(n)) {
        issues.push(issue({
          scope: '场景一', type: '信息丢失', severity: '高',
          description: `医生口述里说了数值「${n}」，清洗后的文本里却找不到它（院内报告里也有这个值）。`,
          expected: `口述与院内报告都包含 ${n}`,
          actual: `场景一输出中没有 ${n}`,
          fix: '在场景一提示词里补充：口述中出现的数值必须原样保留，去噪时不得删除任何数字。',
          evidence: `口述数值：${n}`
        }));
      }
    }
    for (const n of procNums) {
      if (!voiceNums.includes(n) && !truthNums.includes(n)) {
        issues.push(issue({
          scope: '场景一', type: '信息编造', severity: '高',
          description: `清洗后的文本里出现了医生根本没有口述、院内报告也没有的数值「${n}」。`,
          expected: '只能保留口述中出现过的数值',
          actual: `凭空多出 ${n}`,
          fix: '在场景一提示词里补充：纠错只允许改写法（如把错别字纠正），不得新增或改动任何数值。',
          evidence: `疑似编造：${n}`
        }));
      }
    }

    const normVoice = normalizeText(originalVoice);
    const normProc = s1Extracted.normText;
    for (const anchor of ANCHORS) {
      const nameKey = normalizeText(anchor.name);
      const hitVoice = anchor.alt.some(alt => normVoice.includes(normalizeText(alt)));
      if (hitVoice && !normProc.includes(nameKey)) {
        issues.push(issue({
          scope: '场景一', type: '锚点丢失', severity: '中',
          description: `医生口述里提到了部位「${anchor.name}」，清洗后的文本里这个词却没了。`,
          expected: `应保留部位词「${anchor.name}」`,
          actual: `场景一输出中未出现「${anchor.name}」`,
          fix: '在场景一提示词里补充：子宫、内膜、宫颈、卵巢、附件等部位名必须保留，不得当作口语噪声删掉。',
          evidence: anchor.name
        }));
      }
    }
  }

  // ---------- 场景二：processed_text → 报告 ----------
  if (scenario2Status !== '成功') {
    issues.push(issue({
      scope: '场景二', type: '调用失败', severity: '高',
      description: '第二步「生成报告」没有跑成功，这条样例无法比较报告内容。',
      expected: '应返回 findings / conclusion 结构的报告',
      actual: `调用报错：${scenario2Error || '未知错误'}`,
      fix: '检查「场景二」用的模型地址、密钥是否正常；确认提示词没有触发模型的安全拦截。'
    }));
  } else {
    const parsed = parseReportJson(scenario2Text);
    if (!parsed) {
      issues.push(issue({
        scope: '场景二', type: '格式不合规', severity: '中',
        description: '模型没有按规定的 JSON 格式返回结果，程序无法读出「超声所见」和「超声提示」两段内容。',
        expected: '应返回 JSON：{"findings":"…超声所见…","conclusion":"…超声提示…"}',
        actual: `实际返回：${clip(sample(scenario2Text), 140)}`,
        fix: '在场景二提示词里强化格式约束：只输出一个 JSON 对象，字段名固定为 findings 与 conclusion，不要加多余文字或代码块标记。',
        evidence: sample(scenario2Text)
      }));
    } else {
      if (!String(parsed.findings || '').trim()) {
        issues.push(issue({
          scope: '场景二', type: '字段缺失', severity: '中',
          description: '报告里的「超声所见」是空的，模板内容没有被填进去。',
          expected: '应输出完整的超声所见正文',
          actual: '（findings 为空）',
          fix: '检查模板与口述内容是否匹配；确认提示词要求模型把所见内容完整写入 findings 字段。'
        }));
      }
      const truthConclusion = extractConclusion(finalReport);
      if (truthConclusion.trim() && !String(parsed.conclusion || '').trim()) {
        issues.push(issue({
          scope: '场景二', type: '字段缺失', severity: '中',
          description: '院内报告有「超声提示」，但模型输出的 conclusion 是空的。',
          expected: `院内提示：${clip(truthConclusion, 80)}`,
          actual: '（conclusion 为空）',
          fix: '在场景二提示词里补充：必须根据口述与模板生成超声提示（conclusion），不能留空。',
          evidence: truthConclusion
        }));
      }
    }

    const reportText = `${parsed?.findings || ''}\n${parsed?.conclusion || ''}` || scenario2Text;
    const procNums = extractStage1NumbersAndText(processedText).nums;
    const reportNums = uniqNumbers(extractNumberTokens(reportText));
    const truthNums = uniqNumbers(extractNumberTokens(finalReport));

    // 清洗结果里的信息，报告里丢了 → 场景二漏写
    for (const n of procNums) {
      if (!reportNums.includes(n)) {
        issues.push(issue({
          scope: '场景二', type: '信息遗漏', severity: '高',
          description: `清洗后的口述里有数值「${n}」，但生成的报告里没有写进去。`,
          expected: `报告中应写入 ${n}`,
          actual: `报告中未出现 ${n}`,
          fix: '在场景二提示词里补充：口述中出现的测量数值必须逐项写入报告，不得遗漏。',
          evidence: `应写入：${n}`
        }));
      }
    }
    // 报告里出现清洗结果和院内报告都没有的数值 → 场景二编造
    for (const n of reportNums) {
      if (!procNums.includes(n) && !truthNums.includes(n)) {
        issues.push(issue({
          scope: '场景二', type: '信息编造', severity: '高',
          description: `报告里出现了数值「${n}」，但清洗口述和院内报告里都没有这个数。`,
          expected: '报告的数值必须来自口述或模板',
          actual: `凭空多出 ${n}`,
          fix: '在场景二提示词里补充：不得补充口述和模板之外的任何测量数值。',
          evidence: `疑似编造：${n}`
        }));
      }
    }

    // 字段级对比：院内正确报告 vs 模型报告
    const truthFields = extractReportFields(finalReport);
    const reportFields = extractReportFields(reportText);
    for (const [key, value] of Object.entries(truthFields)) {
      const label = fieldLabel(key);
      if (!reportFields[key]) {
        issues.push(issue({
          scope: '场景二', type: '字段缺失', severity: '高',
          description: `报告里缺少「${label}」这一项，院内报告是有这一项的。`,
          expected: `院内报告：${clip(value, 100)}`,
          actual: '（报告中没有这一项）',
          fix: `在场景二提示词里补充：必须输出 ${label}，内容取自口述与模板。`,
          evidence: value
        }));
      } else if (!valuesEquivalent(key, reportFields[key], value)) {
        issues.push(issue({
          scope: '场景二', type: '字段不一致', severity: '高',
          description: `报告里的「${label}」和院内报告对不上（见下方“应为 / 实际”）。`,
          expected: value,
          actual: reportFields[key],
          fix: `在场景二提示词里补充「${label}」的写法要求，使其与院内报告口径一致。`,
          evidence: `院内：${value} ｜ 模型：${reportFields[key]}`
        }));
      }
    }

    // 诊断编造：结论段出现院内报告没有的诊断性词汇
    const truthConclusionText = extractConclusion(finalReport);
    const modelConclusion = parsed?.conclusion || extractConclusion(scenario2Text);
    for (const term of ['腺肌症', '肌瘤可能', '囊块', '囊肿', '积液', '息肉', '恶性', '癌']) {
      if (normalizeText(modelConclusion).includes(term) && !normalizeText(truthConclusionText).includes(term)) {
        issues.push(issue({
          scope: '场景二', type: '结论编造', severity: '高',
          description: `模型的超声提示里出现了诊断词「${term}」，但院内提示并没有这个诊断。`,
          expected: `院内提示：${clip(truthConclusionText, 80) || '（无）'}`,
          actual: `模型提示：${clip(modelConclusion, 80)}`,
          fix: '在场景二提示词里补充：不得自行推断或补充诊断结论，只能按口述与模板给出提示。',
          evidence: term
        }));
      }
    }
    if (normalizeText(modelConclusion).includes('未见明显异常') && !normalizeText(truthConclusionText).includes('未见明显异常')) {
      issues.push(issue({
        scope: '场景二', type: '阴性覆盖阳性', severity: '高',
        description: '模型结论写了「未见明显异常」，但院内提示是阳性描述，把异常情况说成了正常。',
        expected: `院内提示：${clip(truthConclusionText, 80)}`,
        actual: `模型提示：${clip(modelConclusion, 80)}`,
        fix: '在场景二提示词里补充：口述或模板中出现阳性征象时，不得保留「未见明显异常」这类阴性结论。',
        evidence: truthConclusionText
      }));
    }
  }

  return dedupe(issues);
}

/**
 * 统一构造一条问题。
 * description：一句话人话说明「哪里不对」
 * expected / actual：应为 vs 实际，供前端并排展示差异
 * fix：提示词该怎么改
 * evidence / suggestion：兼容旧字段（导出 Excel、历史记录）
 */
function issue({ scope, type, severity, description, expected = '', actual = '', fix = '', evidence = '', suggestion = '' }) {
  return {
    scope,
    type,
    severity,
    description,
    expected,
    actual,
    fix,
    evidence: evidence || expected,
    suggestion: suggestion || fix
  };
}

/**
 * 解析报告生成结果。
 * 院内 Copilot 返回新字段 findingsText / biopsyText / conclusionText，
 * 旧字段 findings / biopsy / conclusion 兼容；新字段存在时优先，即使其值无效。
 * 模型偶尔会在内容里带上「超声所见:」「超声提示:」标题，这里一并去除。
 */
export function parseReportResult(raw) {
  const value = String(raw || '').trim();
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fence ? fence[1].trim() : value;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const pick = (newKey, oldKey) => {
        if (Object.hasOwn(parsed, newKey)) return String(parsed[newKey] ?? '');
        return String(parsed[oldKey] ?? '');
      };
      return {
        findings: stripHeading(pick('findingsText', 'findings'), FINDINGS_HEADING),
        biopsy: pick('biopsyText', 'biopsy'),
        conclusion: stripHeading(pick('conclusionText', 'conclusion'), CONCLUSION_HEADING)
      };
    }
  } catch {
    // 忽略
  }
  return null;
}

const FINDINGS_HEADING = '超声所见|影像所见|内镜所见|检查所见';
const CONCLUSION_HEADING = '超声提示|影像结论|内镜诊断|检查结论|超声结论|检查提示|提示|结论|诊断';

/**
 * 去掉内容开头的标题前缀，如「超声所见:」「超声提示：」。
 * 冒号必须存在才剥离 —— 否则「结论内容」这类正常文本会被误切成「内容」。
 */
function stripHeading(text, pattern) {
  return String(text || '')
    .replace(new RegExp(`^\\s*(?:${pattern})\\s*[:：]\\s*`), '')
    .trim();
}

function parseReportJson(text) {
  return parseReportResult(text);
}

function extractConclusion(text) {
  return splitFindingsConclusion(text).conclusion;
}

/** 字段值语义等价判断：先按字段类型归一，再比较 */
function valuesEquivalent(key, a, b) {
  return normalizeFieldValue(key, a) === normalizeFieldValue(key, b);
}

/**
 * 按字段语义归一：
 * - IUD 只看有/无；
 * - 盆腔积液类阴性描述统一为"无"；
 * - 占位描述忽略「子宫」前缀，并抹掉「肌层 / 突起 / 一个 / 回声区」等
 *   不影响临床含义的修饰与同义写法，避免把措辞差异误判成内容不一致。
 */
function normalizeFieldValue(key, value) {
  const text = normalizeText(value);
  const name = String(key || '');
  if (/IUD/i.test(name)) return /有/.test(text) ? '有' : '无';
  if (/盆腔/.test(name)) {
    const cleaned = text.replace(/[【】\[\]]/g, '');
    return /(无|未见|未|阴性|正常)/.test(cleaned) ? '无' : cleaned;
  }
  if (/占位/.test(name)) {
    return text
      .replace(/^子宫/, '')
      .replace(/(?:中低|中等|低|弱|等|无|高)?回声区/g, '')
      .replace(/肌层|浆膜下|黏膜下|突起|稍|一个|另见|实质|见/g, '')
      .replace(/[（()）]/g, '');
  }
  return text;
}

function normalizeText(text) {
  return String(text || '')
    .replace(/[×xX]/g, '*')
    .replace(/\s+/g, '')
    .replace(/[，,。；;：:、]/g, '')
    .replace(/[（）()]/g, '')
    .toLowerCase();
}

function sample(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > 160 ? `${value.slice(0, 160)}...` : value;
}

/** 截断文本到指定长度，超出补省略号（用于报告片段展示） */
function clip(text, max = 80) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function dedupe(issues) {
  const seen = new Set();
  return issues.filter(item => {
    const key = `${item.scope}|${item.type}|${item.description}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 汇总一批问题，用于总览展示 */
export function summarizeIssues(cases) {
  const scopeCount = { 场景一: 0, 场景二: 0 };
  const typeCount = {};
  const severityCount = { 高: 0, 中: 0, 低: 0 };
  let casesWithIssue = 0;
  for (const item of cases) {
    const issues = item.issues || [];
    if (issues.length) casesWithIssue += 1;
    for (const issueItem of issues) {
      scopeCount[issueItem.scope] = (scopeCount[issueItem.scope] || 0) + 1;
      typeCount[issueItem.type] = (typeCount[issueItem.type] || 0) + 1;
      if (severityCount[issueItem.severity] !== undefined) severityCount[issueItem.severity] += 1;
    }
  }
  const total = cases.length || 1;
  const s1 = scopeCount['场景一'] || 0;
  const s2 = scopeCount['场景二'] || 0;
  let conclusionText = '未发现明显问题';
  if (s1 || s2) {
    if (s1 > s2) conclusionText = `问题主要集中在「场景一：语音转文字修正」（${s1} 项 vs 场景二 ${s2} 项）`;
    else if (s2 > s1) conclusionText = `问题主要集中在「场景二：生成报告」（${s2} 项 vs 场景一 ${s1} 项）`;
    else conclusionText = '两个场景问题数量相当';
  }
  return {
    total: cases.length,
    casesWithIssue,
    issueRate: `${Math.round((casesWithIssue / total) * 100)}%`,
    scopeCount,
    typeCount,
    severityCount,
    conclusionText
  };
}
