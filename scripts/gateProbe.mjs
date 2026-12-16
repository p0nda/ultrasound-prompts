/**
 * 门禁连通性检查 + 单例真实调用验证
 *
 * 用途：门禁前后效果对比模式报「调用失败」时，用来判断到底是
 *   ① 门禁地址不通（WxP 转发通道没开 / 远端服务没起），还是
 *   ② 工具侧的提示词、鉴权或解析出了问题。
 *
 * 它走的是页面测试完全相同的代码路径：callCopilotModel + gateContext，
 * 一例数据发两次请求（SPEECH_TO_TEXT → VOICE_REPORT_GENERATE），
 * 两步共用同一个 CPT_TRACE_ID，这样才能拿到 reportCompare.draft/final。
 *
 * 用法：
 *   node scripts/gateProbe.mjs                     # 只做连通性检查
 *   node scripts/gateProbe.mjs --case 1            # 检查通过后跑 1 例真实数据
 *   node scripts/gateProbe.mjs --wait 120          # 先等门禁恢复（最多 120 秒）
 *   node scripts/gateProbe.mjs --base-url http://127.0.0.1:15445
 *   node scripts/gateProbe.mjs --timeout 20000     # 单次请求超时（毫秒）
 */
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callCopilotModel, resolveCopilotUrl } from '../src/modelClient.js';
import { extractProcessedText, renderPrompt } from '../src/lab/labRunner.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');

function parseArgs(argv) {
  const out = { caseIndex: 0, wait: 0, timeout: 0, baseUrl: '', batch: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--case') out.caseIndex = Math.max(1, Number(argv[++i]) || 1);
    else if (arg === '--wait') out.wait = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === '--timeout') out.timeout = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === '--base-url') out.baseUrl = String(argv[++i] || '');
    else if (arg === '--batch') out.batch = String(argv[++i] || '');
  }
  return out;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function probeHealth(baseUrl) {
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`,
      { signal: AbortSignal.timeout(5000) });
    const text = await response.text();
    return { ok: response.ok, httpStatus: response.status, body: text.slice(0, 200), durationMs: Date.now() - started };
  } catch (error) {
    return {
      ok: false, httpStatus: 0, body: '',
      durationMs: Date.now() - started,
      error: error?.name === 'TimeoutError' ? '连接超时（无任何 HTTP 响应）'
        : (error?.cause?.code || error?.message || String(error))
    };
  }
}

async function waitForGate(baseUrl, seconds) {
  const deadline = Date.now() + seconds * 1000;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt += 1;
    const health = await probeHealth(baseUrl);
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    if (health.ok) {
      console.log(`${stamp}  第 ${attempt} 次：门禁已恢复 → HTTP ${health.httpStatus} ${health.body}`);
      return true;
    }
    console.log(`${stamp}  第 ${attempt} 次：仍不通 → ${health.error || `HTTP ${health.httpStatus}`}`);
    await sleep(8000);
  }
  return false;
}

function pickVoiceBatch(batches, wanted) {
  const list = batches.filter(item => item.cases?.some(c => c.status === '成功' && String(c.voiceText || '').trim()));
  if (!list.length) throw new Error('没有含成功口述的批次，请先生成口述样例');
  if (wanted) {
    const hit = list.find(item => item.id === wanted || item.name?.includes(wanted));
    if (!hit) throw new Error(`未找到批次：${wanted}`);
    return hit;
  }
  return list[0];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const models = await readJson(path.join(DATA, 'models.json'));
  const copilot = models.find(item => item.adapter === 'copilot');
  if (!copilot) throw new Error('models.json 里没有 adapter=copilot 的模型，无法做门禁验证');

  const scenarios = await readJson(path.join(DATA, 'lab/scenarios.json'));
  const templatesRaw = await readJson(path.join(DATA, 'hospital-templates.json'));
  const templates = Array.isArray(templatesRaw) ? templatesRaw : (templatesRaw.templates || []);

  // 门禁地址不落盘（只存在每次运行的记录里），默认用文档地址，可用 --base-url 覆盖。
  const baseUrl = args.baseUrl || 'http://127.0.0.1:15445';

  console.log('──────── 门禁单例验证 ────────');
  console.log(`门禁地址        : ${baseUrl}`);
  console.log(`院内 Copilot    : ${resolveCopilotUrl(copilot.baseUrl)}（hospitalSOID=${copilot.hospitalSOID}）`);
  console.log(`场景一/二模型   : ${copilot.name}`);

  const health = await probeHealth(baseUrl);
  console.log(`\n[1] 健康检查 GET ${baseUrl}/health`);
  if (health.ok) {
    console.log(`    通过：HTTP ${health.httpStatus}，耗时 ${health.durationMs}ms，body=${health.body}`);
  } else {
    console.log(`    失败：耗时 ${health.durationMs}ms，${health.error || `HTTP ${health.httpStatus}`}`);
    console.log('    → 端口即使在 LISTEN，也可能是 WxP 转发通道没开；先在 WxP 客户端重新开启该服务。');
    if (args.wait > 0) {
      console.log(`\n[2] 等待门禁恢复（最多 ${args.wait} 秒）……`);
      const recovered = await waitForGate(baseUrl, args.wait);
      if (!recovered) {
        console.log('\n结论：门禁仍不可达，未发起真实报告请求。');
        process.exitCode = 1;
        return;
      }
    } else {
      console.log('\n结论：门禁不可达，未发起真实报告请求。加 --wait 120 可以先等它恢复。');
      process.exitCode = 1;
      return;
    }
  }

  if (!args.caseIndex) {
    console.log('\n连通性检查通过。加 --case 1 可以跑一例真实数据。');
    return;
  }

  // ---------- 组装一例真实请求 ----------
  const { readdir, writeFile } = await import('node:fs/promises');
  const batchDir = path.join(DATA, 'lab/voice-batches');
  const batches = [];
  for (const file of await readdir(batchDir)) {
    if (!file.endsWith('.json')) continue;
    batches.push(await readJson(path.join(batchDir, file)));
  }
  // readdir 顺序不稳定，按时间倒序，保证默认取到最新批次
  batches.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  const batch = pickVoiceBatch(batches, args.batch);
  const usable = batch.cases.filter(c => c.status === '成功' && String(c.voiceText || '').trim());
  const caseItem = usable[Math.min(args.caseIndex, usable.length) - 1];
  console.log(`\n[2] 取用样例：批次「${batch.name}」第 ${caseItem.sourceRow} 行`);

  const tpl = templates.find(item => item.id === scenarios.scenario2?.templateId) || templates[0];
  const templateParts = { findings: tpl?.findings || '', conclusion: tpl?.conclusion || '' };
  const templateText = tpl?.content || [templateParts.findings, templateParts.conclusion].filter(Boolean).join('\n');

  // 关键：门禁模式下两步请求要发到「门禁地址」，鉴权/机构信息沿用院内 Copilot 配置。
  // 与 labRunner.processCase 的 proxyModel 一致；只换 baseUrl，不换 headers。
  const model = {
    ...copilot,
    baseUrl,
    timeoutMs: args.timeout || Math.max(60000, copilot.timeoutMs || 0)
  };
  const gateContext = { systemSourceNo: 'UIS', traceId: `probe-${crypto.randomUUID()}` };
  console.log(`    实际请求发往：${resolveCopilotUrl(baseUrl)}`);
  console.log(`    门禁追踪号 CPT_TRACE_ID = ${gateContext.traceId}（两步共用）`);

  // ---------- 第一步：语音清洗 ----------
  const s1Prompt = renderPrompt(scenarios.scenario1.promptTemplate, { voiceInfo: caseItem.voiceText });
  console.log('\n[3] SPEECH_TO_TEXT 语音清洗 …');
  const s1 = await callCopilotModel(model, s1Prompt, { sceneCode: 'SPEECH_TO_TEXT', gateContext });
  if (!s1.ok) {
    console.log(`    失败（${s1.durationMs}ms / HTTP ${s1.httpStatus}）：${s1.error}`);
    console.log('\n结论：门禁链路的第一步就不通，问题在门禁/WxP 通道，不在提示词。');
    process.exitCode = 1;
    return;
  }
  const processedText = extractProcessedText(s1.outputText) || caseItem.voiceText;
  console.log(`    成功（${s1.durationMs}ms）清洗结果：${processedText.slice(0, 80)}…`);

  // ---------- 第二步：报告生成（门禁自动质控） ----------
  const s2Prompt = renderPrompt(scenarios.scenario2.promptTemplate, {
    voiceInfo: processedText, processedText, templateInfo: templateText, templateFindings: templateParts.findings,
    templateConclusion: templateParts.conclusion
  });
  console.log('\n[4] VOICE_REPORT_GENERATE 报告生成（门禁自动质控）…');
  const s2 = await callCopilotModel(model, s2Prompt, { sceneCode: 'VOICE_REPORT_GENERATE', gateContext });
  if (!s2.ok) {
    console.log(`    失败（${s2.durationMs}ms / HTTP ${s2.httpStatus}）：${s2.error}`);
    process.exitCode = 1;
    return;
  }
  const draft = s2.reportCompare?.draft;
  const final = s2.reportCompare?.final;
  console.log(`    成功（${s2.durationMs}ms）  门禁结论：${s2.gate?.verdict ?? '无'} / ${s2.gate?.score ?? '-'} 分  changed=${s2.reportCompare?.changed}`);
  if (s2.reportCompareError) console.log(`    对照告警：${s2.reportCompareError}`);

  // 门禁扩展字段缺失时，打印响应顶层结构，用来区分「门禁没开」和「只是没起质控」。
  if (!s2.reportCompare && !s2.gate) {
    let topKeys = [];
    try { topKeys = Object.keys(JSON.parse(s2.rawResponse)); } catch { /* 非 JSON */ }
    console.log('    ⚠ 响应里没有 gate / reportCompare —— 该地址当前的返回像「纯转发」，门禁三步流水线没生效。');
    console.log(`      响应顶层字段：${topKeys.length ? topKeys.join(', ') : '（非 JSON）'}`);
  }

  console.log('\n──────── 门禁前报告（reportCompare.draft）────────');
  console.log(draft ? `${draft.findings}\n【结论】${draft.conclusion}` : '（无）');
  console.log('\n──────── 门禁后报告（reportCompare.final）────────');
  console.log(final ? `${final.findings}\n【结论】${final.conclusion}` : '（无）');

  const evidence = {
    baseUrl, traceId: gateContext.traceId, voiceBatch: batch.id, rowNumber: caseItem.sourceRow,
    synthetic: false, generatedAt: new Date().toISOString(),
    speech: { ok: s1.ok, durationMs: s1.durationMs, processedText },
    report: { ok: s2.ok, durationMs: s2.durationMs, httpStatus: s2.httpStatus, gate: s2.gate ?? null,
      reportCompare: s2.reportCompare ?? null, reportCompareError: s2.reportCompareError || '',
      rawResponseHead: String(s2.rawResponse || '').slice(0, 1500) }
  };
  const outFile = path.join(ROOT, `outputs/门禁单例验证-${Date.now()}.json`);
  await writeFile(outFile, JSON.stringify(evidence, null, 2), 'utf8');
  console.log(`\n证据已保存：${outFile}`);
}

main().catch(error => {
  console.error('运行失败：', error?.message || error);
  process.exitCode = 1;
});
