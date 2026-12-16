/**
 * 报告差异标注。
 *
 * 输入两份自由文本（生成报告 / 正式报告），输出带标记的片段序列：
 *   del  = 生成报告的写法，正式报告改掉了 / 删掉了
 *   add  = 正式报告的写法，生成报告没有 / 写错了
 *   same = 两边相同
 *
 * 对齐粒度用「逗号片段」而不是整句：超声报告里逗号分隔的就是一个个描述项
 * （大小、形态、回声、血流…），句级对齐遇到"两句合并成一句"或"句子调换顺序"
 * 就会连锁错位，把正常内容判成大段删除。片段级配对与顺序无关，边界更准。
 * 但配对不能跨越「。」——句号两侧属于不同段落，跨句配对会把两段内容错误拼接。
 */

/** 片段切分：保留标点，方便原样拼回 */
function splitPieces(text) {
  const raw = String(text || '');
  if (!raw.trim()) return [];
  const out = [];
  let buffer = '';
  for (const ch of raw) {
    buffer += ch;
    if ('，,；;。：:'.includes(ch)) {
      const value = buffer.trim();
      if (value) out.push(value);
      buffer = '';
    }
  }
  const tail = buffer.trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * 部位词：用来阻止"高相似度但指向不同部位"的错误配对。
 * 例：「左卵巢：大小 28*20*18mm」与「右卵巢：大小 30*21*19mm」相似度很高，
 * 但它们是两个不同的项，配对会把两次独立改动合成一次，标注就错了。
 */
const SITE_WORDS = ['左侧', '右侧', '左', '右', '前壁', '后壁', '宫腔', '宫颈', '内膜',
  '肌层', '卵巢', '附件', '盆腔', '子宫', '直肠窝', '髂窝', '阴道顶'];

function siteTags(text) {
  const value = String(text || '');
  const tags = new Set();
  for (const word of SITE_WORDS) {
    if (value.includes(word)) tags.add(word);
  }
  // 「左」「右」被「左侧」「右侧」包含时去掉单字，避免重复计
  if (tags.has('左侧')) tags.delete('左');
  if (tags.has('右侧')) tags.delete('右');
  return tags;
}

/** 两边部位词是否冲突（都有部位词且不完全一致 → 不是同一项） */
function siteConflict(left, right) {
  const a = siteTags(left);
  const b = siteTags(right);
  if (!a.size || !b.size) return false;
  if (a.size !== b.size) return true;
  for (const tag of a) if (!b.has(tag)) return true;
  return false;
}

/** 归一化：抹掉对语义无影响的写法差异，只用于比较 */
function normalize(text) {
  return String(text || '')
    .replace(/[\s\u3000]/g, '')
    .replace(/[，,、；;。：:]/g, '')
    .replace(/[（(]/g, '（').replace(/[）)]/g, '）')
    .replace(/[×xX✕]/g, '*')
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** 相似度：2×共有字符 / 总长 */
function similarity(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const count = new Map();
  for (const ch of a) count.set(ch, (count.get(ch) || 0) + 1);
  let hit = 0;
  for (const ch of b) {
    const n = count.get(ch) || 0;
    if (n > 0) { hit += 1; count.set(ch, n - 1); }
  }
  return (2 * hit) / (a.length + b.length);
}

/** 字符级 diff，返回 [{ kind, text }]，同类相邻合并 */
function charDiff(leftText, rightText) {
  const left = [...String(leftText)];
  const right = [...String(rightText)];
  const n = left.length;
  const m = right.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pieces = [];
  const push = (kind, text) => {
    if (!text) return;
    const last = pieces[pieces.length - 1];
    if (last && last.kind === kind) last.text += text;
    else pieces.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      push('same', left[i]); i += 1; j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('del', left[i]); i += 1;
    } else {
      push('add', right[j]); j += 1;
    }
  }
  while (i < n) { push('del', left[i]); i += 1; }
  while (j < m) { push('add', right[j]); j += 1; }
  return pieces;
}

/**
 * 全局贪心配对：按相似度降序，一个片段只能配一个。
 * 与顺序无关，因此能正确处理"前后调换"与"合并/拆分"；
 * 但部位词冲突的不配，避免把左右卵巢这类独立项合成一条。
 */
function pairPieces(left, right, threshold) {
  const candidates = [];
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) {
      if (siteConflict(left[i], right[j])) continue;
      const score = similarity(left[i], right[j]);
      if (score >= threshold) candidates.push({ i, j, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const usedLeft = new Set();
  const usedRight = new Set();
  const pairOfLeft = new Map();
  const pairOfRight = new Map();
  for (const item of candidates) {
    if (usedLeft.has(item.i) || usedRight.has(item.j)) continue;
    usedLeft.add(item.i);
    usedRight.add(item.j);
    pairOfLeft.set(item.i, item.j);
    pairOfRight.set(item.j, item.i);
  }
  return { pairOfLeft, pairOfRight };
}

/**
 * 两个片段里的数值序列是否不同。
 * 数值（三径、厚度、尺寸）不一样时整段标注比逐字符标注可读得多：
 * 「28*20*18mm」→「31*22*20mm」逐字符会碎成 `2｜8*20｜*18mm`；
 * 整段标红反而一眼看清"这一项数值被改了"。
 */
function numbersDiffer(left, right) {
  const grab = text => String(text || '').match(/\d+(?:\.\d+)?/g) || [];
  const a = grab(left);
  const b = grab(right);
  if (!a.length || !b.length) return false;
  return a.join(',') !== b.join(',');
}

/**
 * 生成带标注的对比块。
 *
 * 返回 {
 *   generated: [{ kind, text, peer }],   // 生成报告侧：same + del
 *   final: [{ kind, text, peer }],       // 正式报告侧：same + add
 *   rows: [{ type, generated, final, note }],
 *   stats: { same, change, add, del },
 *   hasDiff
 * }
 */
export function diffReportText(generatedText, finalText, options = {}) {
  const threshold = Number(options.threshold) || 0.5;
  const left = splitPieces(generatedText);
  const right = splitPieces(finalText);
  const { pairOfLeft, pairOfRight } = pairPieces(left, right, threshold);

  const generated = [];
  const final = [];
  const rows = [];
  const stats = { same: 0, change: 0, add: 0, del: 0 };

  const pushGen = (kind, text, peer = '') => generated.push({ kind, text, peer });
  const pushFin = (kind, text, peer = '') => final.push({ kind, text, peer });

  // —— 生成报告侧 ——
  left.forEach((text, i) => {
    const j = pairOfLeft.get(i);
    if (j === undefined) {
      stats.del += 1;
      pushGen('del', text);
      rows.push({ type: 'del', generated: text, final: '（无）', note: '正式报告没有这一项' });
      return;
    }
    const twin = right[j];
    // 归一化后相同（只差空格/全半角/标点）→ 不算差异，避免满屏无意义高亮
    if (normalize(text) === normalize(twin)) {
      stats.same += 1;
      pushGen('same', text);
      rows.push({ type: 'same', generated: text, final: twin, note: '' });
      return;
    }
    stats.change += 1;
    if (numbersDiffer(text, twin)) {
      // 数值变了：整段标红，配 peer 让读者看到正式报告写的是什么
      pushGen('del', text, twin);
      rows.push({ type: 'change', generated: text, final: twin, note: '数值被修改' });
      return;
    }
    const pieces = charDiff(text, twin);
    const added = pieces.filter(p => p.kind === 'add').map(p => p.text).join('');
    const removed = pieces.some(p => p.kind === 'del');
    if (!removed) {
      // 纯插入（如「等回声」→「中等回声」只多一个「中」）：生成侧没有字符被删，
      // 但整句确实被改了，所以整段标为 mod，避免读者误以为这一句没问题
      pushGen('mod', text, added);
      rows.push({ type: 'change', generated: text, final: twin, note: '被改写' });
      return;
    }
    for (const part of pieces) {
      if (part.kind === 'same') pushGen('same', part.text);
      else if (part.kind === 'del') pushGen('del', part.text, added);
    }
    rows.push({ type: 'change', generated: text, final: twin, note: '改写' });
  });

  // —— 正式报告侧 ——
  right.forEach((text, j) => {
    const i = pairOfRight.get(j);
    if (i === undefined) {
      stats.add += 1;
      pushFin('add', text);
      rows.push({ type: 'add', generated: '（无）', final: text, note: '正式报告多出这一项' });
      return;
    }
    const twin = left[i];
    if (normalize(twin) === normalize(text)) {
      pushFin('same', text);
      return;
    }
    if (numbersDiffer(twin, text)) {
      pushFin('add', text, twin);
      return;
    }
    const pieces = charDiff(twin, text);
    const removed = pieces.filter(p => p.kind === 'del').map(p => p.text).join('');
    for (const part of pieces) {
      if (part.kind === 'same') pushFin('same', part.text);
      else if (part.kind === 'add') pushFin('add', part.text, removed);
    }
  });

  return {
    generated,
    final,
    rows,
    stats,
    hasDiff: stats.add + stats.del + stats.change > 0
  };
}

/** 供后端返回给前端：所见与结论各做一份（不落盘，每次请求实时算） */
export function buildReportDiff(caseItem = {}) {
  const findings = diffReportText(caseItem.genFindings, caseItem.finalFindings);
  const conclusion = diffReportText(caseItem.genConclusion, caseItem.finalConclusion);
  return {
    findings,
    conclusion,
    totals: {
      add: findings.stats.add + conclusion.stats.add,
      del: findings.stats.del + conclusion.stats.del,
      change: findings.stats.change + conclusion.stats.change
    },
    hasDiff: findings.hasDiff || conclusion.hasDiff
  };
}
