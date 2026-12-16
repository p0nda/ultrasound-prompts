import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { exportWorkbook } from '../src/lab/labWorkbook.js';
import { loadDataset } from '../src/eval/datasetLoader.js';
import {
  buildComparisonReport,
  buildRunReport,
  exportEvalWorkbook,
  formatComparisonMarkdown,
  formatMarkdownReport
} from '../src/eval/reporter.js';

test('loadDataset 解析语音直跑格式 Excel（含 v1 基线列）并生成对比报告与 Excel', async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'us-eval-reporter-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const xlsxPath = path.join(tmp, 'run-sample.xlsx');

  const buf = exportWorkbook([{
    name: '语音直跑汇总',
    headers: ['序号', '原始语音文本', '语音文字修正结果', '生成报告结果', '正式报告', '问题详情（评测结果）'],
    rows: [
      [
        1,
        '内膜13。回声欠均。',
        '内膜13mm',
        '超声所见：\n子宫大小：长径mm，内膜厚度13mm\n\n超声提示：\n目前子宫及双卵巢未见明显异常占位。',
        '【子宫】【经阴道】\n内膜厚度13mm，内膜回声欠均。',
        '待评测'
      ]
    ]
  }]);
  await writeFile(xlsxPath, buf);

  const cases = await loadDataset({ xlsxPath });
  assert.equal(cases.length, 1);
  assert.equal(cases[0].idx, 1);
  assert.ok(cases[0].baselineS2.includes('长径mm'));

  const runA = {
    id: 'run-v2',
    promptLabel: 'v2.0.0',
    version: '2.0.0',
    mode: 'structured_json',
    harnessId: 'v2-structured',
    model1Name: 'qwen',
    model2Name: 'qwen',
    templateName: '常规不含卵泡',
    results: [
      {
        idx: 1,
        rowNumber: 2,
        round: 1,
        originalVoice: cases[0].voiceText,
        finalReport: cases[0].finalReport,
        baselineS1: cases[0].baselineS1,
        baselineS2: cases[0].baselineS2,
        scenario1Status: '成功',
        scenario2Status: '成功',
        s1SchemaValid: true,
        scenario1DurationMs: 1200,
        scenario2DurationMs: 1100,
        scenario2Findings: '【子宫】【经阴道】\n内膜厚度13mm，内膜回声欠均，宫内IUD: 无。\n【盆腔积液】：无。',
        scenario2Conclusion: '目前子宫及双卵巢未见明显异常占位。',
        clinicalAudit: {
          passed: true,
          stage1: { callOk: true, parseOk: true, strictJson: true, schemaValid: true },
          stage2: { stage2Ok: true, parseOk: true, emptySlotHits: [], placeholderLeaks: [], headingLeaks: [], unexpandedLongDigits: [], conclusionMutualExclusionViolation: false, missingStage1Numbers: [], endometriumEchoPreserved: true, conclusionFaithful: true },
          issues: []
        }
      }
    ]
  };

  const report = buildRunReport(runA);
  assert.equal(report.auditSummary.passRate, 100);
  assert.ok(report.baselineDelta);
  assert.equal(report.baselineDelta.v1Summary.emptySlotCases, 1);
  assert.equal(report.baselineDelta.v2Summary.emptySlotCases, 0);

  const md = formatMarkdownReport(report);
  assert.ok(md.includes('v2 vs v1 基线对比'));
  const outXlsx = exportEvalWorkbook(report);
  assert.ok(Buffer.isBuffer(outXlsx) && outXlsx.length > 500);

  const runB = structuredClone(runA);
  runB.id = 'run-v2-cand';
  const cmp = buildComparisonReport(runA, runB);
  assert.equal(cmp.delta.passRatePp, 0);
  assert.ok(formatComparisonMarkdown(cmp).includes('运行结果对比报告'));
});
