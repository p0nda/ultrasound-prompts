import test from 'node:test';
import assert from 'node:assert/strict';
import { writeZip } from '../src/xlsx/zip.js';
import { parseWorkbookGeneric } from '../src/lab/labWorkbook.js';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/**
 * 造一份「空单元格写成自闭合 <c r="B2" s="2"/>」的 xlsx。
 * Excel / WPS 导出的表大量出现这种写法，一旦解析只认成对标签，
 * 空单元格会把后一个单元格整段吞掉，导致后面的列整体左移一格。
 */
function buildWorkbook() {
  const strings = ['检查所见', '检查结论', '语音转文字', '所见一', '结论一', '口述一'];
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<sst xmlns="${NS}" count="${strings.length}" uniqueCount="${strings.length}">`
    + strings.map(value => `<si><t>${value}</t></si>`).join('')
    + `</sst>`;
  const cell = (ref, index) => `<c r="${ref}" t="s"><v>${index}</v></c>`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="${NS}"><sheetData>`
    // 表头：A 检查所见 / B 检查结论 / C 语音转文字
    + `<row r="1">${cell('A1', 0)}${cell('B1', 1)}${cell('C1', 2)}</row>`
    // 第 2 行：B 列（检查结论）为空且自闭合，C 列口述有值
    + `<row r="2">${cell('A2', 3)}<c r="B2" s="2"/>${cell('C2', 5)}</row>`
    + `</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheets><sheet name="测试集" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  return writeZip([
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/sharedStrings.xml', data: sst },
    { name: 'xl/worksheets/sheet1.xml', data: sheet }
  ]);
}

test('parseWorkbookGeneric: 自闭合空单元格不会让后面的列左移', () => {
  const parsed = parseWorkbookGeneric(Buffer.from(buildWorkbook()), 0);
  assert.deepEqual(parsed.headers, ['检查所见', '检查结论', '语音转文字']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].rowNumber, 2);
  assert.equal(parsed.rows[0]['检查所见'], '所见一');
  assert.equal(parsed.rows[0]['检查结论'], '');
  assert.equal(parsed.rows[0]['语音转文字'], '口述一');
});
