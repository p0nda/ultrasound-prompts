import { readZipEntries, writeZip } from '../xlsx/zip.js';
import { isXls, parseXlsWorkbook } from '../xlsx/xls.js';

/**
 * 通用表格读写：
 * - 同时支持 .xlsx（ZIP + XML）与 .xls（OLE2 + BIFF8，见 xlsx/xls.js）
 * - parseWorkbookGeneric: 解析为 { sheetName, headers, rows }
 * - listWorksheets: 列出所有工作表名
 * - exportWorkbook: 导出多 sheet 的 .xlsx
 */

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    // 去掉 Excel 不支持的非法控制字符
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
}

function unescapeXml(value) {
  return String(value ?? '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
}

function columnIndex(cellRef) {
  const letters = cellRef.replace(/[0-9]/g, '');
  let index = 0;
  for (const letter of letters) {
    index = index * 26 + letter.charCodeAt(0) - 64;
  }
  return index - 1;
}

function columnName(index) {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function readSharedStrings(entries) {
  const xml = entries.get('xl/sharedStrings.xml');
  if (!xml) return [];
  const text = xml.toString('utf-8');
  return [...text.matchAll(/<si\b[\s\S]*?<\/si>/g)].map(match => {
    const pieces = [...match[0].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => unescapeXml(t[1]));
    return pieces.join('');
  });
}

function readCellValue(cellXml, sharedStrings) {
  const type = (cellXml.match(/\st="([^"]+)"/) || [])[1];
  if (type === 'inlineStr') {
    return unescapeXml((cellXml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
  }
  const value = (cellXml.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1] || '';
  if (type === 's') {
    return sharedStrings[Number(value)] || '';
  }
  return unescapeXml(value);
}

/**
 * 单元格可能是成对标签 <c …>…</c>，也可能是自闭合空单元格 <c r="I2" s="2"/>。
 * 只按成对标签匹配时，自闭合的空单元格会把「下一个单元格」整段吞进来，
 * 导致该行后面的列整体左移一格（表现为某几行某列莫名变空、值跑到前一列）。
 * 这里两种写法都要能识别。
 */
const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

function readSheetRows(sheetXml, sharedStrings) {
  return [...sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)].map(rowMatch => {
    const values = [];
    for (const cellMatch of rowMatch[2].matchAll(CELL_RE)) {
      const ref = ((cellMatch[1] || '').match(/\br="([^"]+)"/) || [])[1];
      if (!ref) continue;
      values[columnIndex(ref)] = readCellValue(`<c${cellMatch[1] || ''}>${cellMatch[2] || ''}</c>`, sharedStrings);
    }
    // 记录表格里的真实行号（Excel 行号从 1 开始，表头占第 1 行）
    const rowNumber = Number((rowMatch[1].match(/\br="(\d+)"/) || [])[1] || 0);
    return { rowNumber, values };
  });
}

/** 列出 xlsx 中所有 sheet 的名字（按 book 顺序） */
function readSheetNames(entries) {
  const workbook = entries.get('xl/workbook.xml');
  if (!workbook) return [];
  const text = workbook.toString('utf-8');
  return [...text.matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\/?>/g)].map(m => unescapeXml(m[1]));
}

function sheetXmlByIndex(entries, index) {
  const direct = entries.get(`xl/worksheets/sheet${index + 1}.xml`);
  if (direct) return direct.toString('utf-8');
  const keys = [...entries.keys()]
    .filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)/)[1]);
      const nb = Number(b.match(/(\d+)/)[1]);
      return na - nb;
    });
  if (!keys[index]) return '';
  return entries.get(keys[index]).toString('utf-8');
}

export function listWorksheets(buffer) {
  if (isXls(buffer)) return parseXlsWorkbook(buffer).map(sheet => sheet.name);
  const entries = readZipEntries(buffer);
  const names = readSheetNames(entries);
  const count = [...entries.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).length;
  return Array.from({ length: count }, (_, i) => names[i] || `Sheet${i + 1}`);
}

/**
 * 把行数据（首行为表头）转成 { headers, rows }；rows 每项为 { rowNumber, [表头]: 文本 }。
 * 入参支持两种形态：纯二维数组（.xls 解析结果），或 { rowNumber, values }（.xlsx，带表格真实行号）。
 */
function matrixToSheet(input) {
  if (!input || !input.length) return { headers: [], rows: [] };
  const normalized = input.map((item, index) => Array.isArray(item)
    ? { rowNumber: index + 2, values: item }
    : { rowNumber: Number(item?.rowNumber) || index + 2, values: item?.values || [] });
  const [head, ...rest] = normalized;
  const headers = dedupeHeaders((head.values || []).map(value => String(value ?? '').trim()));
  const rows = rest
    .filter(item => (item.values || []).some(cell => String(cell ?? '').trim()))
    .map(item => {
      const out = { rowNumber: item.rowNumber };
      headers.forEach((header, colIndex) => {
        out[header] = String(item.values[colIndex] ?? '');
      });
      return out;
    });
  return { headers, rows };
}

/** 解析指定 sheet（默认第一个）为 { sheetName, headers, rows }；自动识别 .xls / .xlsx */
export function parseWorkbookGeneric(buffer, sheetIndex = 0) {
  if (isXls(buffer)) {
    const sheets = parseXlsWorkbook(buffer);
    const sheet = sheets[sheetIndex];
    if (!sheet) throw new Error('.xls 中没有找到指定的工作表');
    const { headers, rows } = matrixToSheet(sheet.rows);
    return { sheetName: sheet.name, headers, rows };
  }

  const entries = readZipEntries(buffer);
  const sharedStrings = readSharedStrings(entries);
  const sheetNames = readSheetNames(entries);
  const xml = sheetXmlByIndex(entries, sheetIndex);
  if (!xml) throw new Error('XLSX 中没有找到工作表');
  const rows = readSheetRows(xml, sharedStrings);
  if (!rows.length) return { sheetName: sheetNames[sheetIndex] || '', headers: [], rows: [] };
  const { headers, rows: dataRows } = matrixToSheet(rows);
  return { sheetName: sheetNames[sheetIndex] || '', headers, rows: dataRows };
}

function dedupeHeaders(headers) {
  const seen = new Map();
  return headers.map((header, index) => {
    let name = header || `列${index + 1}`;
    if (seen.has(name)) {
      const next = seen.get(name) + 1;
      seen.set(name, next);
      name = `${name}_${next}`;
    } else {
      seen.set(name, 1);
    }
    return name;
  });
}

// 正文单元格用 style 1（自动换行 + 顶端对齐），表头用 style 0（默认）
const BODY_STYLE_ID = 1;

function buildSheetXml(headers, rows) {
  const allRows = [headers, ...rows];
  const xmlRows = allRows.map((row, rowIndex) => {
    const style = rowIndex === 0 ? '' : ` s="${BODY_STYLE_ID}"`;
    const cells = row.map((value, colIndex) => {
      const ref = `${columnName(colIndex)}${rowIndex + 1}`;
      const text = value === null || value === undefined ? '' : String(value);
      return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  const cols = buildColsXml(headers);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${xmlRows}</sheetData></worksheet>`;
}

/**
 * 列宽：正文里是整段报告/口述，默认宽度会把文字挤成一条，给个固定宽度配合自动换行。
 * 第一列（序号）窄一点即可。
 */
function buildColsXml(headers) {
  if (!headers?.length) return '';
  const cols = headers.map((_, index) => `<col min="${index + 1}" max="${index + 1}" width="${index === 0 ? 6 : 46}" customWidth="1"/>`).join('');
  return `<cols>${cols}</cols>`;
}

function buildStylesXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>'
    + '<borders count="1"><border/></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>`
    + '</cellXfs>'
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';
}

function safeSheetName(name, index) {
  const cleaned = String(name || '').replace(/[\\/?*[\]:]/g, '_').slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

/**
 * 导出多 sheet xlsx。
 * sheets: [{ name, headers: string[], rows: any[][] }]
 */
export function exportWorkbook(sheets) {
  const list = sheets.filter(Boolean);
  if (!list.length) throw new Error('没有可导出的数据');
  const entries = [];
  const contentOverrides = [];
  const workbookSheets = [];
  const workbookRels = [];

  list.forEach((sheet, index) => {
    const sheetName = safeSheetName(sheet.name, index);
    const headers = sheet.headers || [];
    const rows = sheet.rows || [];
    entries.push({ name: `xl/worksheets/sheet${index + 1}.xml`, data: buildSheetXml(headers, rows) });
    contentOverrides.push(`<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    workbookSheets.push(`<sheet name="${escapeXml(sheetName)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`);
    workbookRels.push(`<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`);
  });
  contentOverrides.push('<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>');
  workbookRels.push(`<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);

  entries.unshift(
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${contentOverrides.join('')}</Types>`
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${workbookSheets.join('')}</sheets></workbook>`
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${workbookRels.join('')}</Relationships>`
    },
    {
      name: 'xl/styles.xml',
      data: buildStylesXml()
    }
  );

  return writeZip(entries);
}
