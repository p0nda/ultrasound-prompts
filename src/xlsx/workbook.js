import { readZipEntries, writeZip } from './zip.js';

const columnMap = {
  序号: 'sequence',
  场景名称: 'sceneName',
  请求时间: 'requestTime',
  响应时间: 'responseTime',
  调用时长: 'duration',
  请求来源: 'source',
  请求参数: 'requestParam',
  请求入参: 'requestParam',
  语音转文字内容: 'voiceText',
  语音转文字: 'voiceText',
  响应结果: 'hospitalResponse'
};

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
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

function readSharedStrings(entries) {
  const xml = entries.get('xl/sharedStrings.xml');
  if (!xml) return [];
  const text = xml.toString('utf-8');
  return [...text.matchAll(/<si\b[\s\S]*?<\/si>/g)].map(match => {
    const item = match[0];
    const pieces = [...item.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => unescapeXml(t[1]));
    return pieces.join('');
  });
}

function readCellValue(cellXml, sharedStrings) {
  const type = (cellXml.match(/\st="([^"]+)"/) || [])[1];
  if (type === 'inlineStr') {
    return unescapeXml((cellXml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
  }
  // <v> 可能带属性（如 xml:space="preserve"），用宽松匹配
  const value = (cellXml.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1] || '';
  if (type === 's') {
    return sharedStrings[Number(value)] || '';
  }
  return unescapeXml(value);
}

// 空单元格常写成自闭合 <c r="I2" s="2"/>，只匹配成对标签会把它后面那个单元格整段吞掉
const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

function readSheetRows(sheetXml, sharedStrings) {
  return [...sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)].map(rowMatch => {
    const row = [];
    for (const cellMatch of rowMatch[2].matchAll(CELL_RE)) {
      const attrs = cellMatch[1] || '';
      const ref = (attrs.match(/\br="([^"]+)"/) || [])[1];
      if (!ref) continue;
      row[columnIndex(ref)] = readCellValue(`<c${attrs}>${cellMatch[2] || ''}</c>`, sharedStrings);
    }
    return row;
  });
}

function firstWorksheet(entries) {
  const direct = entries.get('xl/worksheets/sheet1.xml');
  if (direct) return direct.toString('utf-8');
  const key = [...entries.keys()].find(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  if (!key) throw new Error('XLSX 中没有找到工作表');
  return entries.get(key).toString('utf-8');
}

export function parseWorkbook(buffer) {
  const entries = readZipEntries(buffer);
  const sharedStrings = readSharedStrings(entries);
  const rows = readSheetRows(firstWorksheet(entries), sharedStrings);
  if (rows.length < 2) return [];

  const headers = rows[0].map(value => String(value || '').trim());
  return rows.slice(1).filter(row => row.some(Boolean)).map((row, index) => {
    const item = {
      rowNumber: index + 2,
      sequence: '',
      sceneName: '',
      requestTime: '',
      responseTime: '',
      duration: '',
      source: '',
      requestParam: '',
      voiceText: '',
      hospitalResponse: ''
    };
    headers.forEach((header, colIndex) => {
      const key = columnMap[header];
      if (key) item[key] = String(row[colIndex] || '');
    });
    item.sequence ||= String(row[0] || '');
    item.sceneName ||= String(row[1] || '');
    item.requestTime ||= String(row[2] || '');
    item.responseTime ||= String(row[3] || '');
    item.duration ||= String(row[4] || '');
    item.source ||= String(row[5] || '');
    item.requestParam ||= String(row[6] || '');
    item.hospitalResponse ||= String(row[7] || '');
    return item;
  });
}

function sheetXml(rows) {
  const xmlRows = rows.map((row, rowIndex) => {
    const cells = row.map((value, colIndex) => {
      const ref = `${columnName(colIndex)}${rowIndex + 1}`;
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xmlRows}</sheetData></worksheet>`;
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

export function exportResultsWorkbook(rows) {
  const fixedHeaders = ['原始行号', '场景名称', '请求时间', '请求入参', '医院模型调用时长', '医院模型结果', '医院模型生成问题'];
  const dynamicHeaders = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!fixedHeaders.includes(key) && !dynamicHeaders.includes(key)) {
        dynamicHeaders.push(key);
      }
    }
  }
  const headers = [...fixedHeaders, ...dynamicHeaders];
  const values = [headers, ...rows.map(row => headers.map(header => row[header] ?? ''))];
  const entries = [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="质检结果" sheetId="1" r:id="rId1"/></sheets></workbook>'
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
    },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml(values) }
  ];
  return writeZip(entries);
}
