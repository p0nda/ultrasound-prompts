import test from 'node:test';
import assert from 'node:assert/strict';
import { exportWorkbook, listWorksheets, parseWorkbookGeneric } from '../src/lab/labWorkbook.js';

test('exportWorkbook 与 parseWorkbookGeneric 往返读写中文多 sheet 工作簿', () => {
  const buf = exportWorkbook([
    {
      name: '语音直跑汇总',
      headers: ['序号', '原始语音文本', '正式报告'],
      rows: [
        [1, '后位子宫大小56乘52乘49', '【子宫】【经阴道】\n子宫位置：后位；'],
        [2, '内膜13，回声欠均', '内膜厚度13mm，内膜回声欠均']
      ]
    },
    {
      name: '统计',
      headers: ['指标', '数值'],
      rows: [['总条数', 2]]
    }
  ]);

  const names = listWorksheets(buf);
  assert.deepEqual(names, ['语音直跑汇总', '统计']);

  const sheet0 = parseWorkbookGeneric(buf, 0);
  assert.equal(sheet0.sheetName, '语音直跑汇总');
  assert.deepEqual(sheet0.headers, ['序号', '原始语音文本', '正式报告']);
  assert.equal(sheet0.rows.length, 2);
  assert.equal(sheet0.rows[0]['原始语音文本'], '后位子宫大小56乘52乘49');
  assert.equal(sheet0.rows[1]['正式报告'], '内膜厚度13mm，内膜回声欠均');
});
