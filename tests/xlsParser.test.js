import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { isXls, parseSst, parseXlsWorkbook } from '../src/xlsx/xls.js';

const OLE_HEADER = Buffer.from('d0cf11e0a1b11ae10000000000000000', 'hex');

test('isXls 按 OLE2 魔数识别 .xls', () => {
  assert.equal(isXls(Buffer.concat([OLE_HEADER, Buffer.alloc(16)])), true);
  assert.equal(isXls(Buffer.from('504b0304', 'hex')), false); // ZIP(xlsx) 不是 xls
  assert.equal(isXls(Buffer.alloc(4)), false);
});

// 回归：SST 字符串 grbit 的位测试必须写成 (flags & 0x08) !== 0。
// 曾经误写成 === 1（0x08 & 0x08 === 8，恒不等于 1），导致带富文本的字符串
// 少跳过 runs/ext 字节、pos 从此偏移，其后的共享字符串全部解析失败，
// 表现为「Excel 里有 N 行、平台只认得出前几行」。
test('parseSst 正确处理含 rich text（flags 0x08）的字符串', () => {
  const str1 = Buffer.from('02000901004100420000000000', 'hex'); // cch=2 flags=0x09 runs=1 "AB" + 4 字节富文本
  const str2 = Buffer.from('02000143004400', 'hex');            // cch=2 flags=0x01 "CD"
  const data = Buffer.concat([
    Buffer.from('02000000', 'hex'), // cstTotal
    Buffer.from('02000000', 'hex'), // cstUnique
    str1,
    str2
  ]);
  assert.deepEqual(parseSst([{ type: 0x00fc, data }], 0), ['AB', 'CD']);
});

test('parseSst 处理跨 CONTINUE 记录的长字符串', () => {
  // 6 个字符的字符串：SST 里放前 4 个，CONTINUE 里以编码标志字节开头放后 2 个
  const sst = Buffer.concat([
    Buffer.from('01000000', 'hex'), // cstTotal
    Buffer.from('01000000', 'hex'), // cstUnique
    Buffer.from('060001', 'hex'),   // cch=6 flags=0x01
    Buffer.from('4100420043004400', 'hex') // "ABCD"
  ]);
  const cont = Buffer.from('0145004600', 'hex'); // 标志 0x01 + "EF"
  const records = [
    { type: 0x00fc, data: sst },
    { type: 0x003c, data: cont }
  ];
  assert.deepEqual(parseSst(records, 0), ['ABCDEF']);
});

const REAL_XLS = '/Users/wmm/Desktop/医院原有报告.xls';

test('parseXlsWorkbook 解析院内导出的 .xls（工作表名/表头/全量行）', { skip: !existsSync(REAL_XLS) }, () => {
  const sheets = parseXlsWorkbook(readFileSync(REAL_XLS));
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, '检查结果');

  const rows = sheets[0].rows;
  assert.deepEqual(rows[0].slice(0, 5), ['检查类别', '检查项目', '检查所见', '检查结论', '检查时间']);

  const dataRows = rows.slice(1);
  assert.equal(dataRows.length, 31);
  // 每一行都必须读到「检查所见」和「检查结论」，不能因为共享字符串丢失而变空
  assert.equal(dataRows.filter(row => String(row[2] ?? '').trim()).length, 31);
  assert.equal(dataRows.filter(row => String(row[3] ?? '').trim()).length, 31);
  assert.equal(dataRows[6][4], '2026-07-20 15:27:11');
});
