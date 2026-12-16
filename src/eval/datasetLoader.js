import { readFile } from 'node:fs/promises';
import { listWorksheets, parseWorkbookGeneric } from '../lab/labWorkbook.js';

function guessColumn(headers, candidates) {
  for (const cand of candidates) {
    const exact = headers.find(h => String(h).trim() === cand);
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const partial = headers.find(h => String(h).includes(cand));
    if (partial) return partial;
  }
  return '';
}

function composeFinalReport(findings, conclusion) {
  const f = String(findings || '').trim();
  const c = String(conclusion || '').trim();
  if (!c) return f;
  if (!f) return c;
  if (/超声提示\s*[:：]/.test(c)) return `${f}\n\n${c}`;
  return `${f}\n\n超声提示：\n${c}`;
}

export async function loadDataset({
  voice = '',
  casesPath = '',
  xlsxPath = '',
  sheetIndex = 0,
  voiceColumn = '',
  reportColumns = null,
  only = null,
  limit = 0
} = {}) {
  let items = [];

  if (voice && String(voice).trim()) {
    items = [{
      idx: 1,
      rowNumber: 1,
      voiceText: String(voice).trim(),
      finalReport: '',
      baselineS1: '',
      baselineS2: '',
      baselineReview: ''
    }];
  } else if (casesPath) {
    const raw = JSON.parse(await readFile(casesPath, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.cases) ? raw.cases : []);
    items = list.map((item, i) => ({
      idx: Number(item.idx ?? item.rowNumber ?? (i + 1)),
      rowNumber: Number(item.rowNumber ?? item.idx ?? (i + 1)),
      voiceText: String(item.voiceText ?? item.voice ?? item.originalVoice ?? '').trim(),
      finalReport: String(item.finalReport ?? composeFinalReport(item.pubF ?? item.findings, item.pubC ?? item.conclusion) ?? item.reportText ?? '').trim(),
      baselineS1: String(item.baselineS1 ?? item.s1 ?? '').trim(),
      baselineS2: String(item.baselineS2 ?? '').trim(),
      baselineReview: String(item.baselineReview ?? '').trim(),
      meta: item.item || item.meta || ''
    })).filter(c => c.voiceText);
  } else if (xlsxPath) {
    const buf = await readFile(xlsxPath);
    const sheets = listWorksheets(buf);
    if (!sheets.length) throw new Error(`Excel 文件没有工作表: ${xlsxPath}`);
    const parsed = parseWorkbookGeneric(buf, sheetIndex);
    const headers = parsed.headers || [];

    const vCol = voiceColumn && headers.includes(voiceColumn)
      ? voiceColumn
      : guessColumn(headers, ['原始语音文本', '原始语音', '本段口述', '语音转写', '口述', '语音']);
    if (!vCol) throw new Error(`未能从 Excel 表头中识别语音列；当前表头: ${headers.join(', ')}`);

    let rCols = Array.isArray(reportColumns) && reportColumns.length
      ? reportColumns.filter(c => headers.includes(c))
      : [];
    if (!rCols.length) {
      const fullCol = guessColumn(headers, ['正式报告', '最终规范报告', '最终报告', '院内正确报告']);
      if (fullCol) {
        rCols = [fullCol];
      } else {
        const fCol = guessColumn(headers, ['正式报告所见', '检查所见', '超声所见']);
        const cCol = guessColumn(headers, ['正式报告结论', '检查结论', '超声提示']);
        rCols = [fCol, cCol].filter(Boolean);
      }
    }

    const s1Col = guessColumn(headers, ['语音文字修正结果', '修正结果', '场景一输出']);
    const s2Col = guessColumn(headers, ['生成报告结果', '场景二输出']);
    const revCol = guessColumn(headers, ['问题详情（评测结果）', '问题详情']);
    const idxCol = guessColumn(headers, ['序号']);

    items = parsed.rows.map((row, i) => {
      const voiceText = String(row[vCol] || '').trim();
      const reportParts = rCols.map(c => String(row[c] || '').trim()).filter(Boolean);
      const finalReport = reportParts.length <= 1
        ? (reportParts[0] || '')
        : composeFinalReport(reportParts[0], reportParts.slice(1).join('\n'));
      const idx = idxCol && Number.isFinite(Number(row[idxCol])) && Number(row[idxCol]) > 0
        ? Number(row[idxCol])
        : (i + 1);
      return {
        idx,
        rowNumber: Number(row.rowNumber) || (i + 2),
        voiceText,
        finalReport,
        baselineS1: s1Col ? String(row[s1Col] || '').trim() : '',
        baselineS2: s2Col ? String(row[s2Col] || '').trim() : '',
        baselineReview: revCol ? String(row[revCol] || '').trim() : ''
      };
    }).filter(c => c.voiceText);
  } else {
    throw new Error('请指定输入数据源：--voice、--cases 或 --xlsx');
  }

  if (only) {
    const onlySet = new Set(
      (Array.isArray(only) ? only : String(only).split(','))
        .map(x => Number(String(x).trim()))
        .filter(Number.isFinite)
    );
    if (onlySet.size) {
      items = items.filter(item => onlySet.has(item.idx));
    }
  }
  if (limit && Number(limit) > 0) {
    items = items.slice(0, Number(limit));
  }

  return items;
}
