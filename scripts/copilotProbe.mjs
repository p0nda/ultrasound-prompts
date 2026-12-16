/**
 * 院内 Copilot（UIS）连通性分级探针
 *
 * 用途：跑数据报「无法连接 http://127.0.0.1:16254（UND_ERR_SOCKET）」时，
 * 逐层定位到底断在哪一层。WxP 转发的特点是「端口 LISTEN ≠ 通道通」，
 * 光看 lsof 会误判，必须按层实测：
 *
 *   L1 TCP    本机端口是否 LISTEN、能否完成三次握手
 *   L2 网关   WxP/nginx 转发层是否活着（空 body 应秒回 code 110001 请求头缺失）
 *   L3 鉴权   key 校验链路是否活着（错 key 应秒回 code 110004 无效的key）
 *   L4 业务   真实 key 的完整请求是否返回 —— 这一层挂死 = 院内 UIS 后端无响应
 *
 * 用法：
 *   node scripts/copilotProbe.mjs                     # 默认探测 models.json 里的 copilot 模型
 *   node scripts/copilotProbe.mjs --url http://127.0.0.1:16843
 *   node scripts/copilotProbe.mjs --key st-xxx        # 覆盖 wx-api-key
 *   node scripts/copilotProbe.mjs --probe-timeout 25  # L4 探测等待上限（秒）
 *   node scripts/copilotProbe.mjs --scan              # 扫描 WxP 全部监听口，找出哪个才是 UIS
 *
 * --scan 很重要：WxP 每次重连都可能给同一条服务分配新的本地端口，
 * 配置里写死的 16254 未必还是当前那条。先扫一遍再定端口。
 */
import net from 'node:net';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COPILOT_SCENE_PARAM } from '../src/modelClient.js';
import { resolveEnvSecrets } from '../src/configStore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DATA = path.join(ROOT, 'data');

function parseArgs(argv) {
  const out = { url: '', key: '', scene: 'SPEECH_TO_TEXT', probeTimeout: 25, scan: false, dataDir: DEFAULT_DATA };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--scan') { out.scan = true; continue; }
    if (arg === '--url') out.url = String(argv[++i] || '');
    else if (arg === '--key') out.key = String(argv[++i] || '');
    else if (arg === '--scene') out.scene = String(argv[++i] || '');
    else if (arg === '--probe-timeout') out.probeTimeout = Number(argv[++i]) || 25;
    else if (arg === '--data-dir') out.dataDir = path.resolve(String(argv[++i] || DEFAULT_DATA));
    else if (arg.startsWith('--')) i += 1;
  }
  return out;
}

const line = '─'.repeat(66);

function tcpCheck(host, port) {
  return new Promise(resolve => {
    const started = Date.now();
    const socket = new net.Socket();
    const done = ok => {
      socket.destroy();
      resolve({ ok, ms: Date.now() - started });
    };
    socket.setTimeout(5000);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

async function httpPost(url, headers, body, timeoutMs) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await response.text();
    return { ok: true, httpStatus: response.status, ms: Date.now() - started, body: text.slice(0, 160) };
  } catch (error) {
    return { ok: false, httpStatus: 0, ms: Date.now() - started, body: '',
      error: error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? '超时无任何响应' : (error?.cause?.code || error?.message || String(error)) };
  } finally {
    clearTimeout(timer);
  }
}

export function parseLsofWxpPorts(lsofOutput) {
  const ports = new Set();
  for (const raw of String(lsofOutput || '').split(/\r?\n/)) {
    if (!/^WxP/i.test(raw)) continue;
    const m = raw.match(/127\.0\.0\.1:(\d+)/);
    if (m) ports.add(Number(m[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

export function parseWindowsWxpPorts(tasklistCsvOutput, netstatOutput) {
  const pids = new Set();
  for (const raw of String(tasklistCsvOutput || '').split(/\r?\n/)) {
    const m = raw.trim().match(/^"([^"]+)","(\d+)"/);
    if (m && /wxp/i.test(m[1])) {
      pids.add(m[2]);
    }
  }
  if (!pids.size) return [];
  const ports = new Set();
  for (const raw of String(netstatOutput || '').split(/\r?\n/)) {
    const m = raw.trim().match(/^TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+(?:LISTENING|侦听)\s+(\d+)$/i);
    if (m && pids.has(m[2])) {
      ports.add(Number(m[1]));
    }
  }
  return [...ports].sort((a, b) => a - b);
}

/** 取 WxP Client 当前监听的全部本地端口（重连后端口可能整体变化；兼容 macOS/Linux 与 Windows） */
export function wxpListeningPorts(platform = process.platform) {
  try {
    if (platform === 'win32') {
      const tasklistOut = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
      const netstatOut = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true });
      return parseWindowsWxpPorts(tasklistOut, netstatOut);
    }
    const out = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'latin1' });
    return parseLsofWxpPorts(out);
  } catch {
    return [];
  }
}

async function scanPorts(ports, copilot, args) {
  const resolved = resolveEnvSecrets(copilot);
  const key = args.key || resolved.wxApiKey || resolved.apiKey || '';
  const hospitalSOID = String(resolved.hospitalSOID || '');
  const userId = String(resolved.wxUserId || '');
  const bizCode = String(resolved.wxBizCode || 'WiNEX_PACS');
  const paramKey = COPILOT_SCENE_PARAM[args.scene] || 'speech_to_text';
  console.log(`WxP 当前监听端口：${ports.join(', ') || '（未发现）'}`);
  console.log('逐个探测（错 key 用于识别网关类型，真 key 用于判断是否真能出结果）\n');
  const hits = [];
  for (const port of ports) {
    const url = `http://127.0.0.1:${port}/api/v1/copilot/prompt`;
    const base = { 'wx-user-id': userId, 'wx-biz-code': bizCode, 'wx-scene-code': args.scene };
    const bad = await httpPost(url, { ...base, 'wx-api-key': 'PROBE-INVALID-KEY', 'CPT_TRACE_ID': 'scan-bad' },
      { hospitalSOID, parameters: { [paramKey]: '连通性探测' } }, 8000);
    if (!bad.ok) {
      console.log(`  ${port}  错key ${bad.ms}ms ${bad.error}  → 整条通道无响应，跳过`);
      continue;
    }
    const real = await httpPost(url, { ...base, 'wx-api-key': key, 'CPT_TRACE_ID': 'scan-real' },
      { hospitalSOID, parameters: { [paramKey]: '请把这句口述整理成规范表述：子宫大小正常。' } },
      args.probeTimeout * 1000);
    const isUis = /11000[14]|请求头缺失|无效的key/.test(bad.body);
    const tag = isUis ? 'UIS 系网关' : (/401|认证失败/.test(bad.body) ? '其它网关（key 不匹配）' : '非 Copilot 接口');
    console.log(`  ${port}  ${tag}`);
    console.log(`      错key ${bad.ms}ms  ${bad.body.replace(/\s+/g, ' ').slice(0, 90)}`);
    console.log(`      真key ${real.ok ? `${real.ms}ms  ${real.body.replace(/\s+/g, ' ').slice(0, 90)}` : `${real.ms}ms  ${real.error}`}`);
    if (isUis) hits.push({ port, ok: real.ok });
  }
  console.log('\n' + line);
  const alive = hits.filter(h => h.ok).map(h => h.port);
  if (alive.length) {
    console.log(`可用 UIS 端口：${alive.join(', ')}。把 models.json 里 copilot 的 baseUrl 改成 http://127.0.0.1:${alive[0]}`);
    return;
  }
  if (hits.length) {
    console.log(`UIS 系端口 ${hits.map(h => h.port).join(', ')} 都在，但真实 key 请求全部无响应 → 院侧业务层故障。`);
  } else {
    console.log('没找到 UIS 系网关端口。WxP 里该条服务可能没启动，或在启动后换了新的本地端口。');
  }
  process.exitCode = 1;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const models = JSON.parse(await readFile(path.join(args.dataDir, 'models.json'), 'utf8'));
  const rawCopilot = models.find(item => item.adapter === 'copilot');
  if (!rawCopilot) throw new Error('models.json 里没有 adapter=copilot 的模型');
  const copilot = resolveEnvSecrets(rawCopilot);

  if (args.scan) {
    console.log(line);
    console.log('WxP 端口扫描（--scan）');
    console.log(line);
    const ports = wxpListeningPorts();
    await scanPorts(ports, copilot, args);
    return;
  }

  const baseUrl = (args.url || copilot.baseUrl || '').replace(/\/+$/, '');
  const apiUrl = /\/copilot\/prompt$/i.test(baseUrl) ? baseUrl : `${baseUrl}/api/v1/copilot/prompt`;
  const url = new URL(baseUrl);
  const key = args.key || copilot.wxApiKey || copilot.apiKey || '';
  const hospitalSOID = String(copilot.hospitalSOID || '');
  const userId = String(copilot.wxUserId || '');
  const bizCode = String(copilot.wxBizCode || 'WiNEX_PACS');
  const paramKey = COPILOT_SCENE_PARAM[args.scene] || 'speech_to_text';

  console.log(line);
  console.log('院内 Copilot 分级探针');
  console.log(line);
  console.log(`模型        : ${copilot.name}`);
  console.log(`地址        : ${apiUrl}`);
  console.log(`hospitalSOID: ${hospitalSOID}   wx-user-id: ${userId}   wx-biz-code: ${bizCode}`);
  console.log(`key         : ${key ? key.slice(0, 4) + '***（' + key.length + ' 字符）' : '（未配置）'}`);
  console.log(`探测场景    : ${args.scene}（参数键：${paramKey}）\n`);

  // L1 TCP
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const tcp = await tcpCheck(url.hostname, port);
  console.log(`[L1] TCP 握手 ${url.hostname}:${port}  → ${tcp.ok ? `通（${tcp.ms}ms）` : `不通（${tcp.ms}ms）`}`);
  if (!tcp.ok) {
    console.log('\n结论：本机端口没有进程响应。WxP Client 里该条服务没启动，或客户端整体没开。');
    process.exitCode = 1;
    return;
  }

  // L2 网关层：空 body，无任何鉴权头
  const l2 = await httpPost(apiUrl, {}, {}, 15000);
  console.log(`[L2] 网关层（空 body，无鉴权头）  → ${l2.ok ? `HTTP ${l2.httpStatus}（${l2.ms}ms）${l2.body}` : `失败（${l2.ms}ms）${l2.error}`}`);
  if (!l2.ok) {
    console.log('\n结论：转发通道已断（握手通但无 HTTP 响应）。在 WxP Client 里重启该条服务。');
    process.exitCode = 1;
    return;
  }

  // L3 鉴权层：错 key
  const l3 = await httpPost(apiUrl, {
    'wx-user-id': userId, 'wx-biz-code': bizCode, 'wx-scene-code': args.scene,
    'wx-api-key': 'PROBE-INVALID-KEY', 'CPT_TRACE_ID': 'probe-l3'
  }, { hospitalSOID, parameters: { [paramKey]: '连通性探测' } }, 15000);
  console.log(`[L3] 鉴权层（故意用错 key）       → ${l3.ok ? `HTTP ${l3.httpStatus}（${l3.ms}ms）${l3.body}` : `失败（${l3.ms}ms）${l3.error}`}`);
  if (!l3.ok) {
    console.log('\n结论：key 校验这一层就无响应，网关后端异常，本地无法修复。');
    process.exitCode = 1;
    return;
  }

  // L4 业务层：真实 key
  const l4 = await httpPost(apiUrl, {
    'wx-user-id': userId, 'wx-biz-code': bizCode, 'wx-scene-code': args.scene,
    'wx-api-key': key, 'CPT_TRACE_ID': 'probe-l4'
  }, { hospitalSOID, parameters: { [paramKey]: '请把这句口述整理成规范表述：子宫大小正常。' } },
  args.probeTimeout * 1000);
  console.log(`[L4] 业务层（真实 key，等待上限 ${args.probeTimeout}s）→ ${l4.ok ? `HTTP ${l4.httpStatus}（${l4.ms}ms）${l4.body}` : `失败（${l4.ms}ms）${l4.error}`}`);

  console.log('\n' + line);
  if (l4.ok) {
    console.log('结论：四层全通。此时报「无法连接」多为瞬时抖动，重跑即可。');
    return;
  }
  console.log('结论：L1~L3 全通、L4 无响应 —— WxP 通道和 key 都没问题，');
  console.log('      卡在院内 UIS 后端（请求已被网关受理并转发，但上游不返回）。');
  console.log('      这不是本工具、提示词或本机配置的问题，需要院内 UIS 侧排查。');
  process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch(error => {
    console.error('运行失败：', error?.message || error);
    process.exitCode = 1;
  });
}
