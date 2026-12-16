#!/usr/bin/env node
import crypto from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModels, maskModel } from '../src/configStore.js';
import { callModel } from '../src/modelClient.js';
import { addHospitalTemplate, loadHospitalTemplates, parseDttTemplate } from '../src/promptLab.js';
import { analyzeRun } from '../src/lab/compareAnalysis.js';
import { selectAnalysisModel } from '../public/analysisModel.js';
import { validateRepository, updateManifestChecksums } from '../src/validation/manifestCheck.js';
import { listHarnesses } from '../src/harness/registry.js';
import { runPipeline } from '../src/harness/pipeline.js';
import { loadPromptBundle } from '../src/eval/promptLoader.js';
import { loadDataset } from '../src/eval/datasetLoader.js';
import {
  buildComparisonReport,
  buildRunReport,
  exportEvalWorkbook,
  formatComparisonMarkdown,
  formatMarkdownReport
} from '../src/eval/reporter.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { cmd: positionals[0] || 'help', args: positionals.slice(1), flags };
}

function findModel(models, query, fallbackOnlyEnabled = true) {
  const pool = fallbackOnlyEnabled ? models.filter(m => m.enabled !== false) : models;
  if (!query) {
    return pool.find(m => m.adapter !== 'copilot') || pool[0] || null;
  }
  return pool.find(m => m.id === query || m.id.startsWith(query) || m.name === query || m.name.includes(query)) || null;
}

function printHelp() {
  console.log(`ultrasound-prompts 推理评测与 Harness CLI

用法:
  node scripts/cli.mjs <command> [options]

命令:
  validate [--update-manifest] [--json]   校验 manifest.json 校验和、Schema Draft 2020-12 及 prompt 示例
  list-models [--data-dir data]           列出已配置的推理模型（自动脱敏密钥）
  list-harnesses                          列出可用内置 Harness
  probe [--model <id|name>] [--all]       探测推理网关或门禁代理连通性
  import-dtt <dir-or-file>                导入并去重院内 .dtt 模板到 data/hospital-templates.json
  run | eval [options]                    运行端到端评测流水线（Clean -> Schema -> Generate -> 临床审计）
  analyze <result.json>                   调用评委模型对评测结果执行归因分析
  compare <runA.json> <runB.json>         对比两次运行报告（或 --vs-baseline 对比数据集自带 v1）

run/eval 常用选项:
  --version <semver>      使用 manifest.json 指定版本 (默认 active_version)
  --clean <path>          覆盖 Stage 1 提示词路径
  --gen <path>            覆盖 Stage 2 提示词路径
  --schema <path>         覆盖 Schema 路径
  --scheme <id|name>      从 data/lab/prompt-schemes.json 加载已保存方案
  --harness <id|path>     指定 Harness: passthrough | v2-structured | v2-strict-retry | <custom.mjs>
  --model <id|name>       同时作为 Stage 1 & Stage 2 推理模型
  --s1-model <id|name>    单独指定 Stage 1 模型
  --s2-model <id|name>    单独指定 Stage 2 模型
  --template <id|name>    指定院内模板
  --auto-template         启用基于结构化 JSON 的自动模板路由
  --voice <text>          单条口述直接测试
  --cases <file.json>     从 JSON 测试集加载
  --xlsx <file.xlsx>      从 Excel (.xlsx/.xls) 加载（自动识别语音列、正式报告列与 v1 基线列）
  --only <1,2,3>          仅运行指定序号病例
  --limit <N>             限制最大病例数
  --rounds <N>            多轮运行次数（检测抖动）
  --concurrency <N>       并发数（默认 2）
  --max-tokens <N>        覆盖模型 maxTokens
  --gate-url <url>        通过 US-LLM 门禁代理调用 Copilot 模型
  --resume                从 out-dir/result.json 断点续跑
  --dry-run               仅渲染并预览提示词，不请求远端模型
  --out-dir <dir>         结果输出目录（默认 eval-runs/<timestamp>）
`);
}

async function cmdValidate(flags) {
  if (flags['update-manifest']) {
    const ver = typeof flags.version === 'string' ? flags.version : null;
    const upd = await updateManifestChecksums(REPO_ROOT, ver);
    console.log(`已更新 manifest.json (${upd.version}) ${upd.updated.length} 个产物校验和。`);
  }
  const res = await validateRepository(REPO_ROOT);
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Active Version: ${res.activeVersion}`);
    console.log(`Schema Meta: ${res.schemaMeta.valid ? 'PASS' : 'FAIL'}`);
    for (const c of res.checksumChecks) {
      console.log(`Checksum [${c.key}] ${c.path}: ${c.ok ? 'PASS' : 'FAIL'}`);
    }
    console.log(`Clean 正例校验: ${res.cleanExamples.filter(e => e.ok).length}/${res.cleanExamples.length} PASS`);
    console.log(`Generation 示例校验: ${res.generationExamples.filter(e => e.ok).length}/${res.generationExamples.length} PASS`);
    if (res.errors.length) {
      console.error('\nErrors:');
      res.errors.forEach(e => console.error(`  - ${e}`));
    } else {
      console.log('\nALL VALIDATIONS PASSED.');
    }
  }
  if (!res.ok) process.exitCode = 1;
}

async function cmdListModels(flags) {
  const dataDir = path.resolve(REPO_ROOT, String(flags['data-dir'] || 'data'));
  const models = await loadModels(dataDir);
  if (!models.length) {
    console.log(`未在 ${dataDir}/models.json 找到模型配置（可参考 data/models.example.json）。`);
    return;
  }
  for (const m of models) {
    const masked = maskModel(m);
    console.log([
      masked.id.slice(0, 8),
      masked.enabled ? 'ENABLED ' : 'DISABLED',
      masked.adapter.padEnd(9),
      (masked.model || '-').padEnd(28),
      masked.name,
      `(${masked.baseUrl})`
    ].join('  '));
  }
}

function cmdListHarnesses() {
  for (const h of listHarnesses()) {
    console.log(`${h.id.padEnd(18)} ${h.name}\n  ${h.description}\n  capabilities: ${h.capabilities.join(', ')}`);
  }
}

async function cmdProbe(flags) {
  const dataDir = path.resolve(REPO_ROOT, String(flags['data-dir'] || 'data'));
  if (flags['gate-url']) {
    const url = `${String(flags['gate-url']).replace(/\/+$/, '')}/health`;
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    console.log(`Gate ${url} -> HTTP ${r.status} ${await r.text()}`);
    return;
  }
  const models = await loadModels(dataDir);
  let targets = [];
  if (flags.all) {
    targets = models.filter(m => m.enabled !== false && m.adapter !== 'copilot');
  } else {
    const picked = findModel(models, typeof flags.model === 'string' ? flags.model : '');
    if (!picked) throw new Error('未找到匹配的模型');
    targets = [picked];
  }
  for (const m of targets) {
    const res = await callModel({ ...m, timeoutMs: 20000, maxTokens: 64 }, '请只回复两个字：正常', { maxTokens: 64 });
    console.log(JSON.stringify({
      id: m.id.slice(0, 8),
      name: m.name,
      adapter: m.adapter,
      model: m.model,
      ok: res.ok,
      ms: res.durationMs,
      output: (res.outputText || '').slice(0, 60),
      error: res.error || ''
    }));
    if (!res.ok && !flags.all) process.exitCode = 1;
  }
}

async function collectDttFiles(targetPath) {
  const st = await stat(targetPath);
  if (st.isFile()) return [targetPath];
  const entries = await readdir(targetPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('._') || entry.name === '__MACOSX') continue;
    const full = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectDttFiles(full));
    } else if (/\.dtt$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

async function cmdImportDtt(args, flags) {
  const inputPath = args[0];
  if (!inputPath) throw new Error('请指定 .dtt 文件或目录路径');
  const dataDir = path.resolve(REPO_ROOT, String(flags['data-dir'] || 'data'));
  const files = (await collectDttFiles(path.resolve(REPO_ROOT, inputPath))).sort();
  if (!files.length) throw new Error(`未在 ${inputPath} 找到 .dtt 文件`);

  // 去重：按标准化名称（移除 " (1)"）及 SHA-256 去重
  const seenHashes = new Set();
  const seenNames = new Set();
  const existing = await loadHospitalTemplates(dataDir);
  let imported = 0;
  let skippedDup = 0;

  for (const file of files) {
    const rawName = path.basename(file, path.extname(file));
    const cleanName = rawName.replace(/\s*\(\d+\)$/, '').trim();
    const buf = await readFile(file);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');

    if (seenHashes.has(hash) || seenNames.has(cleanName)) {
      skippedDup += 1;
      console.log(`跳过重复模板: ${path.basename(file)} (与 ${cleanName} 重复)`);
      continue;
    }
    const parsed = parseDttTemplate(buf);
    if (!parsed.findings && !parsed.conclusion) {
      console.log(`跳过空模板: ${path.basename(file)}`);
      continue;
    }
    seenHashes.add(hash);
    seenNames.add(cleanName);
    const matchExisting = existing.find(t => t.name === cleanName);
    await addHospitalTemplate(dataDir, {
      ...(matchExisting ? { id: matchExisting.id } : {}),
      name: cleanName,
      findings: parsed.findings,
      conclusion: parsed.conclusion
    });
    imported += 1;
    console.log(`已导入模板: ${cleanName} (所见 ${parsed.findings.length} 字, 提示 ${parsed.conclusion.length} 字)`);
  }
  console.log(`\n完成：新增/更新 ${imported} 份，去重跳过 ${skippedDup} 份。`);
}

async function cmdRun(flags) {
  const dataDir = path.resolve(REPO_ROOT, String(flags['data-dir'] || 'data'));
  const bundle = await loadPromptBundle({
    repoRoot: REPO_ROOT,
    dataDir,
    version: typeof flags.version === 'string' ? flags.version : '',
    cleanPath: typeof flags.clean === 'string' ? flags.clean : '',
    genPath: typeof flags.gen === 'string' ? flags.gen : '',
    schemaPath: typeof flags.schema === 'string' ? flags.schema : '',
    schemeId: typeof flags.scheme === 'string' ? flags.scheme : ''
  });

  const models = await loadModels(dataDir);
  const sharedModel = typeof flags.model === 'string'
    ? findModel(models, flags.model)
    : findModel(models, '');
  if (typeof flags.model === 'string' && !sharedModel) {
    throw new Error(`未找到匹配 --model「${flags.model}」的可用模型`);
  }
  const s1Query = typeof flags['s1-model'] === 'string' ? flags['s1-model'] : '';
  const s2Query = typeof flags['s2-model'] === 'string' ? flags['s2-model'] : '';
  const model1 = s1Query ? findModel(models, s1Query) : sharedModel;
  if (s1Query && !model1) {
    throw new Error(`未找到匹配 --s1-model「${s1Query}」的可用模型`);
  }
  const model2 = s2Query ? findModel(models, s2Query) : (sharedModel || model1);
  if (s2Query && !model2) {
    throw new Error(`未找到匹配 --s2-model「${s2Query}」的可用模型`);
  }
  if (!flags['dry-run'] && (!model1 || !model2)) {
    throw new Error('未找到可用的启用模型，请先配置 data/models.json');
  }

  const templates = await loadHospitalTemplates(dataDir);
  const templateMap = Object.fromEntries(templates.map(t => [t.id, t]));
  let template = { id: '', name: '', findings: '', conclusion: '', content: '' };
  if (typeof flags.template === 'string') {
    const foundTpl = templates.find(t => t.id === flags.template || t.name === flags.template || t.name.includes(flags.template));
    if (!foundTpl) throw new Error(`未找到院内模板「${flags.template}」`);
    template = foundTpl;
  } else if (templates.length) {
    template = templates.find(t => t.name.includes('常规不含卵泡') || t.name.includes('常规（不含卵泡）')) || templates[0];
  }

  const cases = await loadDataset({
    voice: typeof flags.voice === 'string' ? flags.voice : '',
    casesPath: typeof flags.cases === 'string' ? path.resolve(REPO_ROOT, flags.cases) : '',
    xlsxPath: typeof flags.xlsx === 'string' ? path.resolve(REPO_ROOT, flags.xlsx) : '',
    sheetIndex: Number(flags['sheet-index'] || 0),
    voiceColumn: typeof flags['voice-col'] === 'string' ? flags['voice-col'] : '',
    only: flags.only || null,
    limit: Number(flags.limit || 0)
  });
  if (!cases.length) throw new Error('数据集没有可用的测试病例');

  const harnessId = typeof flags.harness === 'string' ? flags.harness : bundle.defaultHarnessId;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.resolve(REPO_ROOT, String(flags['out-dir'] || path.join('eval-runs', `${bundle.label.replace(/[^a-zA-Z0-9._-]+/g, '_')}-${stamp}`)));
  await mkdir(outDir, { recursive: true });
  const resultJsonPath = path.join(outDir, 'result.json');

  console.log(`提示词: ${bundle.label} (${bundle.mode}) | Harness: ${harnessId}`);
  console.log(`模型: S1=${model1?.name || 'dry-run'} / S2=${model2?.name || 'dry-run'} | 模板=${template.name || '无'}`);
  console.log(`病例数: ${cases.length} | 轮次: ${Number(flags.rounds || 1)} | 并发: ${Number(flags.concurrency || 2)} | 输出: ${outDir}`);

  const gateSettings = flags['gate-url']
    ? { enabled: true, baseUrl: String(flags['gate-url']), systemSourceNo: String(flags['system-source-no'] || 'UIS') }
    : null;

  const pipelineOut = await runPipeline({
    cases,
    cleanPrompt: bundle.cleanPrompt,
    genPrompt: bundle.genPrompt,
    schema: bundle.schema,
    expectedMode: bundle.mode,
    harness: harnessId,
    repoRoot: REPO_ROOT,
    model1: model1 || { id: 'dry', name: 'dry-run', maxTokens: 4000 },
    model2: model2 || model1 || { id: 'dry', name: 'dry-run', maxTokens: 4000 },
    template,
    templateMap,
    templateAutoSelect: Boolean(flags['auto-template']),
    gateSettings,
    maxTokens: Number(flags['max-tokens'] || 0),
    concurrency: Number(flags.concurrency || 2),
    rounds: Number(flags.rounds || 1),
    outFile: resultJsonPath,
    resume: Boolean(flags.resume),
    force: Boolean(flags.force),
    dryRun: Boolean(flags['dry-run']),
    onProgress: ({ completed, total, latest }) => {
      const a = latest.clinicalAudit;
      const schemaMark = latest.s1SchemaValid === undefined ? '' : (latest.s1SchemaValid ? ' Schema✓' : ' Schema✗');
      console.log(`[${completed}/${total}] #${latest.idx ?? latest.rowNumber} S1=${latest.scenario1Status}${schemaMark} S2=${latest.scenario2Status} Audit=${a?.passed ? 'PASS' : 'FAIL'} (${(latest.scenario1DurationMs || 0) + (latest.scenario2DurationMs || 0)}ms)`);
    }
  });

  if (flags['dry-run']) {
    await writeFile(path.join(outDir, 'dry-run.json'), JSON.stringify(pipelineOut.results, null, 2), 'utf8');
    console.log(`\nDry-run 预览已写入: ${path.join(outDir, 'dry-run.json')}`);
    return;
  }

  const runRecord = {
    id: `eval-${stamp}`,
    name: bundle.label,
    promptLabel: bundle.label,
    version: bundle.version,
    mode: bundle.mode,
    harnessId,
    model1Id: model1.id,
    model1Name: model1.name,
    model2Id: model2.id,
    model2Name: model2.name,
    templateId: template.id,
    templateName: template.name,
    templateText: template.content,
    templateParts: { findings: template.findings, conclusion: template.conclusion },
    scenario1: { name: '语音转文字修正', promptTemplate: bundle.cleanPrompt, modelId: model1.id, modelName: model1.name },
    scenario2: { name: '生成报告', promptTemplate: bundle.genPrompt, modelId: model2.id, modelName: model2.name },
    ...pipelineOut
  };

  if (flags.analyze) {
    const judgeModel = flags['judge-model']
      ? findModel(models, String(flags['judge-model']))
      : selectAnalysisModel(models);
    console.log(`\n正在调用评测模型 (${judgeModel.name}) 做深度语义归因...`);
    await analyzeRun({
      dataDir,
      run: runRecord,
      modelId: judgeModel.id,
      batchSize: Number(flags['batch-size'] || 5)
    });
  }

  const report = buildRunReport(runRecord);
  const md = formatMarkdownReport(report);
  const xlsxBuf = exportEvalWorkbook(report);
  await writeFile(resultJsonPath, JSON.stringify(runRecord, null, 2), 'utf8');
  await writeFile(path.join(outDir, 'report.md'), md, 'utf8');
  await writeFile(path.join(outDir, 'report.xlsx'), xlsxBuf);

  console.log('\n=== 评测汇总 ===');
  console.log(`临床断言通过率: ${report.auditSummary.passed}/${report.auditSummary.total} (${report.auditSummary.passRate}%)`);
  if (report.auditSummary.s1SchemaChecked > 0) {
    console.log(`Schema 通过率: ${report.auditSummary.s1SchemaValid}/${report.auditSummary.s1SchemaChecked} (${report.auditSummary.s1SchemaValidRate}%)`);
  }
  console.log(`空槽=${report.auditSummary.emptySlotCases} | 泄漏=${report.auditSummary.leakCases} | 互斥违规=${report.auditSummary.mutualExclusionViolations} | 缺数=${report.auditSummary.missingNumbersCases}`);
  if (report.baselineDelta) {
    console.log(`vs v1 基线: 通过率 ${report.baselineDelta.v1Summary.passRate}% -> ${report.baselineDelta.v2Summary.passRate}% (${report.baselineDelta.passRateDeltaPp >= 0 ? '+' : ''}${report.baselineDelta.passRateDeltaPp}pp)`);
  }
  console.log(`产出文件:\n  - ${resultJsonPath}\n  - ${path.join(outDir, 'report.md')}\n  - ${path.join(outDir, 'report.xlsx')}`);
}

async function cmdAnalyze(args, flags) {
  const target = args[0];
  if (!target) throw new Error('请指定待分析的 result.json 路径');
  const fullPath = path.resolve(REPO_ROOT, target);
  const dataDir = path.resolve(REPO_ROOT, String(flags['data-dir'] || 'data'));
  const runRecord = JSON.parse(await readFile(fullPath, 'utf8'));
  runRecord.status = 'completed';
  const models = await loadModels(dataDir);
  const judgeModel = flags['judge-model']
    ? findModel(models, String(flags['judge-model']))
    : selectAnalysisModel(models);
  if (!judgeModel) throw new Error('未找到可用评测模型');
  console.log(`使用评测模型 ${judgeModel.name} 分析 ${runRecord.results?.length || 0} 条样例...`);
  await analyzeRun({
    dataDir,
    run: runRecord,
    modelId: judgeModel.id,
    batchSize: Number(flags['batch-size'] || 5)
  });
  const report = buildRunReport(runRecord);
  await writeFile(fullPath, JSON.stringify(runRecord, null, 2), 'utf8');
  await writeFile(path.join(path.dirname(fullPath), 'report.md'), formatMarkdownReport(report), 'utf8');
  console.log(`分析完成，已更新 ${fullPath} 与 report.md`);
}

async function cmdCompare(args, flags) {
  const pathA = args[0];
  if (!pathA) throw new Error('请至少提供一个运行结果 JSON 文件路径');
  const runA = JSON.parse(await readFile(path.resolve(REPO_ROOT, pathA), 'utf8'));

  let md = '';
  if (flags['vs-baseline'] || !args[1]) {
    const rep = buildRunReport(runA);
    md = formatMarkdownReport(rep);
  } else {
    const runB = JSON.parse(await readFile(path.resolve(REPO_ROOT, args[1]), 'utf8'));
    const cmp = buildComparisonReport(runA, runB);
    md = formatComparisonMarkdown(cmp);
  }
  if (typeof flags['out-md'] === 'string') {
    await writeFile(path.resolve(REPO_ROOT, flags['out-md']), md, 'utf8');
  }
  console.log(md);
}

async function main() {
  const { cmd, args, flags } = parseCliArgs(process.argv.slice(2));
  if (cmd === 'help' || cmd === '--help' || flags.help) {
    printHelp();
    return;
  }
  if (cmd === 'validate') return cmdValidate(flags);
  if (cmd === 'list-models') return cmdListModels(flags);
  if (cmd === 'list-harnesses') return cmdListHarnesses();
  if (cmd === 'probe') return cmdProbe(flags);
  if (cmd === 'import-dtt') return cmdImportDtt(args, flags);
  if (cmd === 'run' || cmd === 'eval') return cmdRun(flags);
  if (cmd === 'analyze') return cmdAnalyze(args, flags);
  if (cmd === 'compare') return cmdCompare(args, flags);
  throw new Error(`未知命令: ${cmd}（运行 --help 查看用法）`);
}

main().catch(err => {
  console.error(`执行失败: ${err?.message || err}`);
  process.exitCode = 1;
});
