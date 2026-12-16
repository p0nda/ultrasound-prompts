import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deleteModel, loadModels, maskModel, upsertModel } from './configStore.js';
import {
  DEFAULT_HOSPITAL_TEMPLATE,
  addHospitalTemplate,
  deleteHospitalTemplate,
  ensureDefaultHospitalTemplate,
  loadHospitalTemplates
} from './promptLab.js';
import { handleLabApi } from './lab/labRouter.js';
import { markInterruptedAnalyses, markInterruptedLabRuns } from './lab/labStore.js';

const processStartedAtMs = Date.now();
const processStartedAt = new Date(processStartedAtMs).toISOString();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, '..');
const defaultPublicDir = path.join(defaultRepoRoot, 'public');
const defaultDataDir = path.join(defaultRepoRoot, 'data');

process.on('uncaughtException', error => {
  console.error(`[未捕获异常] ${new Date().toISOString()}`, error);
});
process.on('unhandledRejection', error => {
  console.error(`[未处理的 Promise 拒绝] ${new Date().toISOString()}`, error);
});

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
}

async function readBufferBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function parseMultipartFile(buffer, contentType) {
  const boundary = (contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/) || [])[1]
    || (contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/) || [])[2];
  if (!boundary) throw new Error('上传请求缺少 boundary');
  const marker = Buffer.from(`--${boundary}`);
  const parts = [];
  let start = buffer.indexOf(marker);
  while (start >= 0) {
    const next = buffer.indexOf(marker, start + marker.length);
    if (next < 0) break;
    const part = buffer.subarray(start + marker.length + 2, next - 2);
    parts.push(part);
    start = next;
  }
  for (const part of parts) {
    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd < 0) continue;
    const headers = part.subarray(0, headerEnd).toString('utf-8');
    if (!/filename=/i.test(headers)) continue;
    const filename = (headers.match(/filename="([^"]+)"/i) || [])[1] || 'upload.xlsx';
    return {
      filename,
      data: part.subarray(headerEnd + 4)
    };
  }
  throw new Error('没有找到上传的 Excel 文件');
}

async function sendFile(res, filePath) {
  const ext = path.extname(filePath);
  const body = await readFile(filePath);
  const headers = {
    'content-type': contentTypes[ext] || 'application/octet-stream',
    'content-length': body.length
  };
  if (['.html', '.js', '.css'].includes(ext)) {
    headers['cache-control'] = 'no-cache, no-store, must-revalidate';
    headers.pragma = 'no-cache';
  }
  res.writeHead(200, headers);
  res.end(body);
}

function safePublicPath(publicDir, pathname) {
  const requested = pathname === '/' ? '/lab.html' : pathname;
  const normalized = path.normalize(decodeURIComponent(requested)).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.resolve(publicDir, `.${normalized}`);
  if (!fullPath.startsWith(publicDir)) {
    return null;
  }
  return fullPath;
}

export function createServer(options = {}) {
  const repoRoot = path.resolve(options.repoRoot || defaultRepoRoot);
  const publicDir = path.resolve(options.publicDir || defaultPublicDir);
  const dataDir = path.resolve(options.dataDir || defaultDataDir);
  const modelCaller = options.modelCaller || undefined;

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          startedAt: processStartedAt,
          startedAtMs: processStartedAtMs
        });
        return;
      }

      const labHandled = await handleLabApi({
        req,
        res,
        url,
        dataDir,
        repoRoot,
        modelCaller,
        helpers: { sendJson, readJsonBody, readBufferBody, parseMultipartFile }
      });
      if (labHandled) return;

      if (url.pathname === '/api/models') {
        if (req.method === 'GET') {
          const models = await loadModels(dataDir);
          sendJson(res, 200, { models: models.map(maskModel) });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const saved = await upsertModel(dataDir, body);
          sendJson(res, 200, { model: maskModel(saved) });
          return;
        }
      }

      const modelMatch = url.pathname.match(/^\/api\/models\/([^/]+)$/);
      if (modelMatch) {
        const id = decodeURIComponent(modelMatch[1]);
        if (req.method === 'PUT') {
          const body = await readJsonBody(req);
          const saved = await upsertModel(dataDir, { ...body, id });
          sendJson(res, 200, { model: maskModel(saved) });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await deleteModel(dataDir, id);
          sendJson(res, deleted ? 200 : 404, deleted ? { ok: true } : { error: '模型不存在' });
          return;
        }
      }

      if (url.pathname === '/api/hospital-templates') {
        if (req.method === 'GET') {
          await ensureDefaultHospitalTemplate(dataDir);
          const templates = await loadHospitalTemplates(dataDir);
          sendJson(res, 200, { templates, defaultTemplate: DEFAULT_HOSPITAL_TEMPLATE });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const template = await addHospitalTemplate(dataDir, body);
          sendJson(res, 200, { template });
          return;
        }
      }

      const hospitalTemplateDeleteMatch = url.pathname.match(/^\/api\/hospital-templates\/([^/]+)$/);
      if (hospitalTemplateDeleteMatch && req.method === 'DELETE') {
        const deleted = await deleteHospitalTemplate(dataDir, decodeURIComponent(hospitalTemplateDeleteMatch[1]));
        sendJson(res, deleted ? 200 : 404, deleted ? { ok: true } : { error: '院内模板不存在' });
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: '接口不存在' });
        return;
      }

      if (req.method !== 'GET') {
        sendJson(res, 405, { error: '当前地址只支持 GET' });
        return;
      }

      const filePath = safePublicPath(publicDir, url.pathname);
      if (!filePath) {
        sendJson(res, 403, { error: '文件路径不允许访问' });
        return;
      }
      await sendFile(res, filePath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        sendJson(res, 404, { error: '页面不存在' });
        return;
      }
      console.error(`[${req.method} ${req.url}] 处理失败:`, error?.stack || error?.message || error);
      sendJson(res, 500, { error: error.message || '服务处理失败' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`妇科超声提示词 & Harness 推理评测平台已启动：http://${host}:${port}`);
    markInterruptedLabRuns(defaultDataDir)
      .then(count => {
        if (count) console.log(`已将 ${count} 个上次未完成的测试任务标记为「已中断」`);
      })
      .catch(error => console.error('标记中断任务失败:', error?.message || error));
    markInterruptedAnalyses(defaultDataDir)
      .then(count => {
        if (count) console.log(`已将 ${count} 条记录残留的「模型分析中」状态标记为中断`);
      })
      .catch(error => console.error('清理分析状态失败:', error?.message || error));
  });
}
