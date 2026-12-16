import { parseChineseSequence } from '../lab/labCompare.js';

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_SEQ_RE = /[零一二三四五六七八九十两]{2,}/g;
const MEASURE_SINGLE_CONTEXT = [
  '大小', '长度', '厚度', '直径', '单层', '分离', '中断', '扩张', '陷凹',
  '厚', '长', '宽', '径', '约', '凹', '子宫', '内膜', '内蒙', '内摸',
  '宫颈', '宫紧', '工颈', '宫径', '卵巢', '卵槽', '卵曹', '暖巢', '乱巢',
  '附件', '附近', '付件', '盆腔', '后陷凹', '后线凹', '宫腔', '颈管', '结节', '肌瘤'
].join('|');

const CN_SINGLE_MEASURE_RE = new RegExp(
  `(?:${MEASURE_SINGLE_CONTEXT})\\s*([零一二三四五六七八九十两])(?![零一二三四五六七八九十两次天号岁月日周])`,
  'g'
);

/**
 * 抽取临床测量数值，主动过滤“次/天/号/岁/月/日/周/年/点钟”等问诊时间次数噪声。
 */
export function extractMeasurementNumbers(text) {
  let raw = String(text || '')
    .replace(/"schema_version"\s*:\s*"[^"]*"/g, '')
    .replace(/[×xX]/g, '*');

  // 清除数字/中文数字紧跟非测量单位的噪声（保留“评分1分”）
  raw = raw.replace(/(?<!评分)\b\d+(?:\.\d+)?\s*(?:次|天|号|岁|月|日|周|年|点钟?)/g, ' ');
  raw = raw.replace(/(?:十[零一二三四五六七八九]?|[二三四五六七八九]?十[零一二三四五六七八九]?|[零一二三四五六七八九两])\s*(?:次|天|号|岁|月|日|周|年|点钟?)/g, ' ');

  const tokens = [];
  for (const m of raw.matchAll(/\d+(?:\.\d+)?/g)) {
    const val = Number(m[0]);
    if (Number.isFinite(val)) tokens.push(val);
  }
  for (const m of raw.matchAll(CN_SEQ_RE)) {
    tokens.push(...parseChineseSequence(m[0]));
  }
  for (const m of raw.matchAll(CN_SINGLE_MEASURE_RE)) {
    if (m[1] === '十') tokens.push(10);
    else if (CN_DIGIT[m[1]] !== undefined) tokens.push(CN_DIGIT[m[1]]);
  }
  return [...new Set(tokens.filter(n => Number.isFinite(n) && n > 0))];
}

/**
 * 从 schema_v2 结构化对象中递归提取所有临床测量数值（排除 schema_version 与布尔值）。
 */
export function extractStructuredNumbers(structuredData) {
  const nums = [];
  const walk = (node, key = '') => {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (typeof node === 'number') {
      if (Number.isFinite(node) && node > 0) nums.push(node);
      return;
    }
    if (typeof node === 'string') {
      if (key === 'schema_version') return;
      for (const n of extractMeasurementNumbers(node)) nums.push(n);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, key);
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        walk(v, k);
      }
    }
  };
  walk(structuredData);
  return [...new Set(nums)];
}

/** 检测结构化 JSON 的径线/厚度字段里是否误填 0 */
export function findZeroMeasurements(structuredData) {
  const hits = [];
  const ZERO_KEYS = new Set([
    'length', 'width', 'ap', 'thickness_mm', 'single_layer_mm', 'cavity_separation_mm',
    'left', 'right', 'length_mm', 'depth_mm', 'height_mm', 'width_mm', 'residual_myometrium_mm',
    'diameter_mm', 'posterior_mm', 'anterior_mm', 'size_mm', 'diameter_range_mm'
  ]);
  const walk = (node, pathStr = '$', key = '') => {
    if (node === null || node === undefined) return;
    if (typeof node === 'number') {
      if (node === 0 && ZERO_KEYS.has(key)) hits.push(pathStr);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${pathStr}[${idx}]`, key));
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        walk(v, `${pathStr}.${k}`, k);
      }
    }
  };
  walk(structuredData);
  return hits;
}

const EMPTY_SLOT_PATTERNS = [
  { name: '长径空槽', re: /长径\s*[:：]?\s*mm/ },
  { name: '左右径空槽', re: /左右径\s*[:：]?\s*mm/ },
  { name: '前后径空槽', re: /前后径\s*[:：]?\s*mm/ },
  { name: '内膜厚度空槽', re: /内膜厚度\s*[:：]?\s*mm/ },
  { name: '内膜单层空槽', re: /内膜单层\s*[:：]?\s*mm/ },
  { name: '宫腔分离空槽', re: /宫腔分离\s*[:：]?\s*mm/ },
  { name: '宫颈长度空槽', re: /宫颈长度\s*[:：]?\s*mm/ },
  { name: '大小空槽', re: /大小\s*[:：]?\s*mm/ },
  { name: '直径空槽', re: /直径\s*[:：]?\s*mm/ },
  { name: '深度空槽', re: /深度\s*[:：]?\s*mm/ },
  { name: '上下径空槽', re: /上下径\s*[:：]?\s*mm/ },
  { name: '外缘距浆膜面空槽', re: /外缘距浆膜面\s*[:：]?\s*mm/ },
  { name: '零径填充', re: /\*0+(?:\.0+)?mm/ },
  { name: '冒号空单位', re: /[:：]\s*mm(?=[，,。；;\s]|$)/ },
  { name: '多普勒空值', re: /\b(?:PI|RI)\s*[:：]\s*(?=[，,。；;\n]|$)/ }
];

const PLACEHOLDER_LEAK_PATTERNS = [
  /\{voiceInfo\}/,
  /\{templateInfo\}/,
  /\{structuredData\}/,
  /\{processedText\}/,
  /\{exam_route\}/,
  /\{position\}/,
  /\{length\}/,
  /\{width\}/,
  /\{ap\}/,
  /\{depth_mm\}/,
  /\{height_mm\}/,
  /\{residual_myometrium_mm\}/,
  /\{single_layer_mm\}/,
  /\{cavity_separation_mm\}/,
  /【\d+[a-z]?】/
];

function normPhrase(text) {
  return String(text || '')
    .replace(/\s+/g, '')
    .replace(/[，,。；;：:、（）()【】\[\]]/g, '')
    .replace(/不均匀/g, '不均')
    .replace(/欠均匀/g, '欠均')
    .toLowerCase();
}

export function auditStage1({
  callOk = true,
  originalVoice = '',
  stage1Raw = '',
  stage1Parsed = null,
  schemaValidation = null
}) {
  const issues = [];
  if (!callOk) {
    issues.push({ code: 'S1_CALL_FAILED', severity: 'ERROR', message: 'Stage 1 调用失败' });
  }
  const parseOk = Boolean(stage1Parsed?.parseOk);
  if (callOk && !parseOk) {
    issues.push({ code: 'S1_INVALID_JSON', severity: 'ERROR', message: stage1Parsed?.parseError || 'Stage 1 输出不是合法 JSON' });
  }
  const strictJson = Boolean(stage1Parsed?.strictJson);
  const schemaValid = schemaValidation ? Boolean(schemaValidation.valid) : null;
  if (schemaValidation && !schemaValidation.valid) {
    issues.push({
      code: 'S1_SCHEMA_INVALID',
      severity: 'ERROR',
      message: `Schema 校验失败 (${schemaValidation.errors.length} 处): ${schemaValidation.errors.slice(0, 3).map(e => `${e.path}: ${e.message}`).join('；')}`
    });
  }

  const zeroHits = stage1Parsed?.structuredData ? findZeroMeasurements(stage1Parsed.structuredData) : [];
  if (zeroHits.length) {
    issues.push({ code: 'S1_ZERO_MEASUREMENT', severity: 'ERROR', message: `禁止把缺失径线填为 0: ${zeroHits.join(', ')}` });
  }

  const voiceNums = extractMeasurementNumbers(originalVoice);
  const s1Nums = stage1Parsed?.structuredData
    ? extractStructuredNumbers(stage1Parsed.structuredData)
    : extractMeasurementNumbers(stage1Parsed?.processedText || stage1Raw);
  const missingVoiceNumbers = voiceNums.filter(n => !s1Nums.includes(n));
  if (callOk && parseOk && missingVoiceNumbers.length) {
    issues.push({
      code: 'S1_MISSING_VOICE_NUMBERS',
      severity: 'WARN',
      message: `口述测量数值未在 Stage 1 输出中出现: ${missingVoiceNumbers.join(', ')}`
    });
  }

  return {
    callOk,
    parseOk,
    strictJson,
    mode: stage1Parsed?.mode || 'unknown',
    schemaValid,
    schemaErrorCount: schemaValidation ? schemaValidation.errors.length : 0,
    zeroHits,
    voiceNums,
    s1Nums,
    missingVoiceNumbers,
    issues
  };
}

export function auditStage2({
  stage2Ok = true,
  stage2Parsed = null,
  stage1Parsed = null,
  findings = '',
  conclusion = ''
}) {
  const issues = [];
  const f = String(findings || '');
  const c = String(conclusion || '');
  const combined = `${f}\n${c}`;
  const fCompact = f.replace(/[ \t\u3000]+/g, '');
  const cCompact = c.replace(/[ \t\u3000]+/g, '');

  if (!stage2Ok) {
    issues.push({ code: 'S2_CALL_FAILED', severity: 'ERROR', message: 'Stage 2 调用失败' });
  }
  const parseOk = Boolean(stage2Parsed);
  if (stage2Ok && !parseOk) {
    issues.push({ code: 'S2_INVALID_JSON', severity: 'ERROR', message: 'Stage 2 输出未能解析为有效报告 JSON' });
  }
  if (stage2Ok && parseOk && !f.trim()) {
    issues.push({ code: 'S2_EMPTY_FINDINGS', severity: 'ERROR', message: 'findings 为空' });
  }
  if (stage2Ok && parseOk && !c.trim()) {
    issues.push({ code: 'S2_EMPTY_CONCLUSION', severity: 'ERROR', message: 'conclusion 为空' });
  }

  const emptySlotHits = [];
  for (const pat of EMPTY_SLOT_PATTERNS) {
    if (pat.re.test(fCompact) || pat.re.test(cCompact)) {
      emptySlotHits.push(pat.name);
    }
  }
  if (emptySlotHits.length) {
    issues.push({ code: 'S2_EMPTY_SLOT', severity: 'ERROR', message: `出现空槽/零径: ${emptySlotHits.join('、')}` });
  }

  const placeholderLeaks = [];
  for (const re of PLACEHOLDER_LEAK_PATTERNS) {
    const m = combined.match(re);
    if (m) placeholderLeaks.push(m[0]);
  }
  if (placeholderLeaks.length) {
    issues.push({ code: 'S2_PLACEHOLDER_LEAK', severity: 'ERROR', message: `模板或协议占位符泄漏: ${placeholderLeaks.join('、')}` });
  }

  const headingLeaks = [];
  if (/^\s*超声所见\s*[:：]/m.test(f)) headingLeaks.push('findings含超声所见标题');
  if (/^\s*超声提示\s*[:：]/m.test(c)) headingLeaks.push('conclusion含超声提示标题');
  if (headingLeaks.length) {
    issues.push({ code: 'S2_HEADING_LEAK', severity: 'WARN', message: headingLeaks.join('、') });
  }

  const unexpandedLongDigits = [...combined.matchAll(/\d{6,}/g)].map(m => m[0]);
  if (unexpandedLongDigits.length) {
    issues.push({ code: 'S2_UNSPLIT_DIGITS', severity: 'ERROR', message: `存在 6 位以上未切分连续数字: ${unexpandedLongDigits.join(', ')}` });
  }

  const normalSentence = '目前子宫及双卵巢未见明显异常占位';
  const normC = normPhrase(c);
  const normNormal = normPhrase(normalSentence);
  const hasNormal = normC.includes(normNormal);
  const remainderAfterNormal = normC.replace(normNormal, '');
  const conclusionMutualExclusionViolation = hasNormal && remainderAfterNormal.length > 0;
  if (conclusionMutualExclusionViolation) {
    issues.push({
      code: 'S2_CONCLUSION_MUTUAL_EXCLUSION',
      severity: 'ERROR',
      message: '存在阳性结论同时又输出了“目前子宫及双卵巢未见明显异常占位”'
    });
  }

  const unvoicedNotDetectedInConclusion = /(未探及|未暴露)/.test(c);
  if (unvoicedNotDetectedInConclusion) {
    issues.push({ code: 'S2_NOT_DETECTED_IN_CONCLUSION', severity: 'ERROR', message: '未探及/未暴露不应写入 conclusion' });
  }

  // Stage 1 -> Stage 2 数值守恒
  let missingStage1Numbers = [];
  if (stage1Parsed?.parseOk) {
    const s1Nums = stage1Parsed.structuredData
      ? extractStructuredNumbers(stage1Parsed.structuredData)
      : extractMeasurementNumbers(stage1Parsed.processedText);
    const s2Nums = extractMeasurementNumbers(combined);
    missingStage1Numbers = s1Nums.filter(n => !s2Nums.includes(n));
    if (missingStage1Numbers.length) {
      issues.push({
        code: 'S2_MISSING_NUMBERS',
        severity: 'ERROR',
        message: `Stage 1 数值未写入报告: ${missingStage1Numbers.join(', ')}`
      });
    }
  }

  // 结构化协议专项断言：内膜回声保留 & 结论忠实度
  let endometriumEchoPreserved = null;
  let conclusionFaithful = null;
  const sd = stage1Parsed?.structuredData;
  if (sd && typeof sd === 'object') {
    const endoEcho = String(sd.endometrium?.echogenicity || '').trim();
    if (endoEcho) {
      endometriumEchoPreserved = /内膜[^\n。]*?(?:欠均|不均|极不均|回声)/.test(f);
      if (!endometriumEchoPreserved) {
        issues.push({
          code: 'S2_MISSING_ENDOMETRIUM_ECHO',
          severity: 'ERROR',
          message: `Stage 1 含内膜回声「${endoEcho}」，但 findings 未保留内膜回声描述`
        });
      }
    }

    if (Array.isArray(sd.conclusions)) {
      if (sd.conclusions.length === 0) {
        conclusionFaithful = hasNormal && !remainderAfterNormal;
        if (!conclusionFaithful) {
          issues.push({
            code: 'S2_CONCLUSION_HALLUCINATION',
            severity: 'ERROR',
            message: `Stage 1 conclusions 为空，但 conclusion 未忠实输出默认正常句（实际：${c.slice(0, 60)}）`
          });
        }
      } else {
        const missingConclusions = [];
        for (const item of sd.conclusions) {
          const txt = String(item?.text || '').trim();
          if (!txt) continue;
          const nTxt = normPhrase(txt);
          if (nTxt.includes('产后子宫内膜') && normC.includes('产后子宫') && normC.includes('内膜')) {
            continue;
          }
          if (!normC.includes(nTxt)) {
            missingConclusions.push(txt);
          }
          if (item?.orads) {
            const nOrads = normPhrase(item.orads);
            if (!normC.includes(nOrads)) {
              missingConclusions.push(`O-RADS:${item.orads}`);
            }
          }
        }
        conclusionFaithful = !hasNormal && missingConclusions.length === 0;
        if (missingConclusions.length) {
          issues.push({
            code: 'S2_CONCLUSION_UNFAITHFUL',
            severity: 'ERROR',
            message: `Stage 1 结论未完整忠实渲染: ${missingConclusions.join('、')}`
          });
        }
      }
    }
  }

  const errorCount = issues.filter(i => i.severity === 'ERROR').length;
  return {
    stage2Ok,
    parseOk,
    emptySlotHits,
    placeholderLeaks,
    headingLeaks,
    unexpandedLongDigits,
    conclusionMutualExclusionViolation,
    unvoicedNotDetectedInConclusion,
    missingStage1Numbers,
    endometriumEchoPreserved,
    conclusionFaithful,
    passed: errorCount === 0,
    issues
  };
}

export function auditCase({
  originalVoice = '',
  stage1Ok = true,
  stage1Raw = '',
  stage1Parsed = null,
  schemaValidation = null,
  stage2Ok = true,
  stage2Parsed = null,
  findings = '',
  conclusion = ''
}) {
  const s1 = auditStage1({
    callOk: stage1Ok,
    originalVoice,
    stage1Raw,
    stage1Parsed,
    schemaValidation
  });
  const s2 = auditStage2({
    stage2Ok,
    stage2Parsed,
    stage1Parsed,
    findings,
    conclusion
  });
  const allIssues = [...s1.issues, ...s2.issues];
  const passed = s1.issues.every(i => i.severity !== 'ERROR') && s2.passed;
  return {
    passed,
    stage1: s1,
    stage2: s2,
    issues: allIssues
  };
}

export function summarizeAudits(audits = []) {
  const total = audits.length;
  const pct = (num, den) => (den > 0 ? Number(((num / den) * 100).toFixed(1)) : null);

  let passed = 0;
  let s1CallOk = 0;
  let s1ParseOk = 0;
  let s1StrictJson = 0;
  let s1SchemaChecked = 0;
  let s1SchemaValid = 0;
  let s2CallOk = 0;
  let s2ParseOk = 0;
  let emptySlotCases = 0;
  let leakCases = 0;
  let unsplitDigitsCases = 0;
  let mutualExclusionViolations = 0;
  let missingNumbersCases = 0;
  let endoChecked = 0;
  let endoPreserved = 0;
  let concChecked = 0;
  let concFaithful = 0;

  for (const a of audits) {
    if (!a) continue;
    if (a.passed) passed += 1;
    if (a.stage1?.callOk) s1CallOk += 1;
    if (a.stage1?.parseOk) s1ParseOk += 1;
    if (a.stage1?.strictJson) s1StrictJson += 1;
    if (a.stage1?.schemaValid !== null && a.stage1?.schemaValid !== undefined) {
      s1SchemaChecked += 1;
      if (a.stage1.schemaValid) s1SchemaValid += 1;
    }
    if (a.stage2?.stage2Ok) s2CallOk += 1;
    if (a.stage2?.parseOk) s2ParseOk += 1;
    if (a.stage2?.emptySlotHits?.length) emptySlotCases += 1;
    if ((a.stage2?.placeholderLeaks?.length || 0) + (a.stage2?.headingLeaks?.length || 0) > 0) leakCases += 1;
    if (a.stage2?.unexpandedLongDigits?.length) unsplitDigitsCases += 1;
    if (a.stage2?.conclusionMutualExclusionViolation) mutualExclusionViolations += 1;
    if (a.stage2?.missingStage1Numbers?.length) missingNumbersCases += 1;
    if (a.stage2?.endometriumEchoPreserved !== null && a.stage2?.endometriumEchoPreserved !== undefined) {
      endoChecked += 1;
      if (a.stage2.endometriumEchoPreserved) endoPreserved += 1;
    }
    if (a.stage2?.conclusionFaithful !== null && a.stage2?.conclusionFaithful !== undefined) {
      concChecked += 1;
      if (a.stage2.conclusionFaithful) concFaithful += 1;
    }
  }

  return {
    total,
    passed,
    passRate: pct(passed, total),
    s1CallOk,
    s1ParseOk,
    s1ParseRate: pct(s1ParseOk, total),
    s1StrictJson,
    s1SchemaChecked,
    s1SchemaValid,
    s1SchemaValidRate: pct(s1SchemaValid, s1SchemaChecked),
    s2CallOk,
    s2ParseOk,
    s2ParseRate: pct(s2ParseOk, total),
    emptySlotCases,
    emptySlotRate: pct(emptySlotCases, total),
    leakCases,
    leakFreeRate: pct(total - leakCases, total),
    unsplitDigitsCases,
    mutualExclusionViolations,
    missingNumbersCases,
    numericFidelityRate: pct(total - missingNumbersCases, total),
    endoChecked,
    endoPreserved,
    endoPreservedRate: pct(endoPreserved, endoChecked),
    concChecked,
    concFaithful,
    concFaithfulRate: pct(concFaithful, concChecked)
  };
}
