import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { saveModels } from '../src/configStore.js';
import { analyzeRun, buildCaseBlock, normalizeIssues, parseAnalysisJson } from '../src/lab/compareAnalysis.js';
import { loadComparePrompts, saveComparePrompts } from '../src/lab/labStore.js';
import { DEFAULT_ADVICE_PROMPT, DEFAULT_ISSUE_PROMPT } from '../src/lab/comparePrompts.js';

function makeRun() {
  return {
    id: 'run-test',
    status: 'completed',
    scenario1: { promptTemplate: '场景一提示词' },
    scenario2: { promptTemplate: '场景二提示词', modelId: 'm1' },
    results: [
      {
        rowNumber: 2, originalVoice: '子宫大小六十七七十七六十八', finalReport: '长径67mm，左右径77mm，前后径68mm',
        scenario1ProcessedText: '长径67mm，左右径77mm，前后径68mm', scenario2Output: '{"findings":"长径67mm","conclusion":""}',
        scenario2Findings: '长径67mm', scenario2Conclusion: '', issues: [], issuesSource: 'rule'
      },
      {
        rowNumber: 3, originalVoice: '宫紧四十一', finalReport: '宫颈长度41mm',
        scenario1ProcessedText: '宫颈长度41mm', scenario2Output: '{"findings":"宫颈长度41mm","conclusion":""}',
        scenario2Findings: '宫颈长度41mm', scenario2Conclusion: '', issues: [], issuesSource: 'rule'
      }
    ]
  };
}

async function setupDataDir() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'voice-ai-analysis-'));
  await saveModels(dataDir, [{ id: 'm1', name: '测试模型', baseUrl: 'https://api.deepseek.com', model: 'demo', maxTokens: 4000 }]);
  return dataDir;
}

test('内置对比分析提示词包含必需占位符', () => {
  assert.ok(DEFAULT_ISSUE_PROMPT.includes('{cases}'));
  assert.ok(DEFAULT_ISSUE_PROMPT.includes('{scenario1Prompt}'));
  assert.ok(DEFAULT_ISSUE_PROMPT.includes('{scenario2Prompt}'));
  assert.ok(DEFAULT_ADVICE_PROMPT.includes('{issuesJson}'));
});

test('样例文本块包含四份文本', () => {
  const block = buildCaseBlock(makeRun().results[0], 1);
  assert.ok(block.includes('行号 2'));
  assert.ok(block.includes('原始口述'));
  assert.ok(block.includes('场景一输出'));
  assert.ok(block.includes('场景二输出'));
  assert.ok(block.includes('院内正确报告'));
});

test('解析模型输出：直接 JSON / 代码块 / 截断抢救', () => {
  const direct = parseAnalysisJson('{"cases":[{"rowNumber":2,"verdict":"无明显问题","issues":[]}]}');
  assert.equal(direct.cases.length, 1);
  assert.equal(direct.cases[0].verdict, '无明显问题');
  assert.equal(direct.complete, true, '严格解析成功应标记为完整');

  const fenced = parseAnalysisJson('```json\n{"cases":[{"rowNumber":3,"issues":[]}]}\n```');
  assert.equal(fenced.cases[0].rowNumber, 3);
  assert.equal(fenced.complete, true);

  // 输出被截断，应把已完整的对象抢救出来，并标记为不完整
  const truncated = parseAnalysisJson(
    '{"cases":[{"rowNumber":2,"verdict":"无明显问题","issues":[]},{"rowNumber":3,"verdict":"有问题","issu'
  );
  assert.ok(truncated, '应能抢救出部分结果');
  assert.equal(truncated.cases.length, 1);
  assert.equal(truncated.cases[0].rowNumber, 2);
  assert.equal(truncated.complete, false, '截断抢救的结果应标记为不完整');

  assert.equal(parseAnalysisJson('完全不是 JSON'), null);
});

test('问题字段会被收敛到合法取值', () => {
  const issues = normalizeIssues([
    { scope: '乱写', type: '乱写', severity: '乱写', description: '有问题', fix: '改这里' },
    { scope: '场景一', type: '信息丢失', severity: '高', description: '' }
  ]);
  assert.equal(issues.length, 1, 'description 为空的条目应被丢弃');
  assert.equal(issues[0].scope, '无法判断');
  assert.equal(issues[0].type, '写错不一致');
  assert.equal(issues[0].severity, '中');
  assert.equal(issues[0].suggestion, '改这里', 'suggestion 应与 fix 同步（兼容导出）');
});

test('analyzeRun：按批调用模型并把结果合并回样例', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  const calls = [];
  const modelCaller = async (model, prompt) => {
    calls.push(prompt);
    assert.ok(prompt.includes('院内正确报告'), '提示词应带上样例文本');
    assert.ok(!prompt.includes('{cases}'), '占位符应已被替换');
    return {
      ok: true,
      outputText: JSON.stringify({
        cases: [
          { rowNumber: 2, verdict: '无明显问题', issues: [] },
          {
            rowNumber: 3,
            verdict: '有问题',
            issues: [{
              scope: '场景一', type: '信息丢失', severity: '中',
              description: '口述的「宫颈」在清洗后丢了', expected: '宫颈长度41mm', actual: '（缺失）',
              evidence: '对比口述与场景一输出', fix: '在场景一提示词里补一句'
            }]
          }
        ]
      })
    };
  };

  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });
  assert.equal(calls.length, 2, '两条样例一批：初评一次 + 复核一次');
  assert.equal(result.analysis.status, 'completed');
  assert.equal(result.analysis.doneBatches, 1);
  assert.equal(result.analysis.failedBatches, 0);
  assert.equal(result.analysis.analyzedCases, 2);

  const row2 = result.results.find(item => item.rowNumber === 2);
  const row3 = result.results.find(item => item.rowNumber === 3);
  assert.equal(row2.issues.length, 0);
  assert.equal(row2.issuesSource, 'model');
  assert.equal(row3.issues.length, 1);
  assert.equal(row3.issues[0].scope, '场景一');
  assert.equal(result.summary.scopeCount['场景一'], 1);
});

test('analyzeRun：输出完整但漏行时不再保留规则兜底，明确标记评测失败', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  // 两条都先塞上"规则兜底误报"
  for (const item of run.results) {
    item.issues = [{ scope: '场景二', type: '字段缺失', severity: '高', description: '规则误报' }];
  }
  const modelCaller = async () => ({
    ok: true,
    // 只返回了行 2，行 3 被省略（模型常见的省事写法）
    outputText: '{"cases":[{"rowNumber":2,"verdict":"无明显问题","issues":[]}]}'
  });

  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });
  const row2 = result.results.find(item => item.rowNumber === 2);
  const row3 = result.results.find(item => item.rowNumber === 3);
  assert.equal(row2.issues.length, 0);
  assert.equal(row3.issues.length, 0, '旧规则结果不再参与判定');
  assert.equal(row3.issuesSource, 'failed', '漏行不能视为模型判定通过');
  assert.deepEqual(result.analysis.failedRows, [3]);
});

test('analyzeRun：复核丢行时不得收缩覆盖范围', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  // 两条都先塞上"规则兜底误报"，只要行 3 被漏掉就会退回规则结果
  for (const item of run.results) {
    item.issues = [{ scope: '场景二', type: '字段缺失', severity: '高', description: '规则误报' }];
  }
  const modelCaller = async (model, prompt) => {
    // 复核提示词以"超声报告质控的复核员"开头，用它区分初评 / 复核
    if (prompt.includes('超声报告质控的复核员')) {
      // 复核只回了行 2，把行 3 漏掉了
      return { ok: true, outputText: '{"cases":[{"rowNumber":2,"verdict":"无明显问题","issues":[]}]}' };
    }
    return {
      ok: true,
      outputText: JSON.stringify({
        cases: [
          { rowNumber: 2, verdict: '无明显问题', issues: [] },
          { rowNumber: 3, verdict: '无明显问题', issues: [] }
        ]
      })
    };
  };

  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });
  assert.equal(result.analysis.failedBatches, 0, '复核漏写行不应把整批判为失败');
  assert.deepEqual(result.analysis.failedRows, []);
  const row3 = result.results.find(item => item.rowNumber === 3);
  assert.equal(row3.issuesSource, 'model', '复核漏写行时应用初评结果兜住，而不是丢弃');
  assert.equal(row3.issues.length, 0);
});

test('analyzeRun：初评漏行时会单独重试这些行', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  for (const item of run.results) {
    item.issues = [{ scope: '场景二', type: '字段缺失', severity: '高', description: '规则误报' }];
  }
  let issueCalls = 0;
  const modelCaller = async (model, prompt) => {
    if (prompt.includes('超声报告质控的复核员')) {
      return { ok: true, outputText: '{"cases":[{"rowNumber":2,"verdict":"无明显问题","issues":[]}]}' };
    }
    issueCalls += 1;
    // 第一次初评（含行 2、行 3）只回行 2；漏行重试时输入只剩行 3，回行 3
    const onlyReturn = prompt.includes('行号 3') && !prompt.includes('行号 2') ? 3 : 2;
    return { ok: true, outputText: JSON.stringify({ cases: [{ rowNumber: onlyReturn, verdict: '无明显问题', issues: [] }] }) };
  };

  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });
  assert.equal(issueCalls, 2, '初评一次 + 漏行单独重试一次');
  assert.equal(result.analysis.retriedBatches, 1, '应记录触发过重试');
  assert.equal(result.analysis.doneBatches, 1, '重试补上漏行后整批算完成');
  assert.equal(result.analysis.failedBatches, 0);
  assert.deepEqual(result.analysis.failedRows, []);
  const row3 = result.results.find(item => item.rowNumber === 3);
  assert.equal(row3.issuesSource, 'model');
  assert.equal(row3.issues.length, 0);
});

test('analyzeRun：输出被截断时，未覆盖的样例标记评测失败', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  for (const item of run.results) {
    item.issues = [{ scope: '场景二', type: '字段缺失', severity: '高', description: '规则兜底' }];
  }
  const modelCaller = async () => ({
    ok: true,
    outputText: '{"cases":[{"rowNumber":2,"verdict":"无明显问题","issues":[]},{"rowNumber":3,"verdict":"有问'
  });

  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });
  const row2 = result.results.find(item => item.rowNumber === 2);
  const row3 = result.results.find(item => item.rowNumber === 3);
  assert.equal(row2.issues.length, 0);
  assert.equal(row2.issuesSource, 'model');
  assert.equal(row3.issuesSource, 'failed', '截断漏行不判定为通过');
  assert.deepEqual(row3.issues, []);
  assert.deepEqual(result.analysis.failedRows, [3]);
});

test('analyzeRun：整批失败会自动拆半重试', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  let call = 0;
  const modelCaller = async (model, prompt) => {
    call += 1;
    if (call === 1) return { ok: false, error: '接口调用超时（已等待 120 秒）' };
    const row = prompt.includes('行号 2') ? 2 : 3;
    return { ok: true, outputText: JSON.stringify({ cases: [{ rowNumber: row, verdict: '无明显问题', issues: [] }] }) };
  };

  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });
  assert.equal(call, 5, '整批失败一次 + 拆半后两次成功，每次成功还各带一次复核');
  assert.equal(result.analysis.doneBatches, 1);
  assert.equal(result.analysis.failedBatches, 0);
  assert.deepEqual(result.analysis.failedRows, []);
  assert.equal(result.results[0].issuesSource, 'model');
});

test('analyzeRun：同一条记录已有进行中的分析时拒绝重入', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  run.analysis = { status: 'running', updatedAt: new Date().toISOString() };
  await assert.rejects(
    () => analyzeRun({ dataDir, run, batchSize: 2, modelCaller: async () => { throw new Error('不该被调用'); } }),
    /正在分析中/
  );
  // 僵死超过 15 分钟的允许重来
  run.analysis = { status: 'running', updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString() };
  const again = await analyzeRun({
    dataDir,
    run,
    batchSize: 2,
    modelCaller: async () => ({ ok: true, outputText: JSON.stringify({ cases: run.results.map(item => ({ rowNumber: item.rowNumber, verdict: '无明显问题', issues: [] })) }) })
  });
  assert.equal(again.analysis.status, 'completed');
});

test('analyzeRun：某批失败时不保留该批的规则兜底结果', async () => {
  const dataDir = await setupDataDir();
  const run = makeRun();
  run.results[0].issues = [{ scope: '场景二', type: '字段缺失', severity: '高', description: '规则兜底结果' }];

  const modelCaller = async () => ({ ok: false, error: '模型超时' });
  const result = await analyzeRun({ dataDir, run, batchSize: 2, modelCaller });

  assert.equal(result.analysis.status, 'failed');
  assert.equal(result.analysis.failedBatches, 1);
  assert.deepEqual(result.analysis.failedRows, [2, 3]);
  assert.equal(result.results[0].issuesSource, 'failed');
  assert.deepEqual(result.results[0].issues, [], '失败批不使用规则兜底');
  assert.ok(result.analysis.error.includes('超时'));
});

test('对比分析提示词可保存并读回', async () => {
  const dataDir = await setupDataDir();
  const saved = await saveComparePrompts(dataDir, { issuePrompt: '自定义 {cases}', advicePrompt: '自定义 {issuesJson}' });
  assert.equal(saved.issuePrompt, '自定义 {cases}');
  const loaded = await loadComparePrompts(dataDir);
  assert.equal(loaded.advicePrompt, '自定义 {issuesJson}');
  // 传空串表示恢复默认
  const reset = await saveComparePrompts(dataDir, { issuePrompt: '', advicePrompt: '' });
  assert.equal(reset.issuePrompt, DEFAULT_ISSUE_PROMPT);
});
