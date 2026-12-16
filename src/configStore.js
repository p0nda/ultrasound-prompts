import path from 'node:path';
import crypto from 'node:crypto';
import { readJsonFile, writeJsonFile } from './jsonFile.js';

const defaults = {
  authType: 'bearer',
  timeoutMs: 120000,
  maxTokens: 4000,
  temperature: 0.1,
  enabled: true,
  thinkingLevel: ''
};

function modelFile(dataDir) {
  return path.join(dataDir, 'models.json');
}

function maskSecret(value = '') {
  if (!value) return '';
  if (value.length <= 4) return '*'.repeat(value.length);
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value)) return value;
  const head = value.startsWith('sk-') ? value.slice(0, 3) : value.slice(0, 2);
  const tail = value.slice(-2);
  return `${head}${'*'.repeat(8)}${tail}`;
}

function maskCustomHeaders(raw = '') {
  if (!raw) return '';
  return String(raw)
    .split('\n')
    .map(line => {
      const idx = line.indexOf(':');
      if (idx <= 0) return line;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (/^(authorization|wx-api-key|x-api-key|x-api-secret|api-key)$/i.test(key)) {
        return `${key}: ${maskSecret(val)}`;
      }
      return line;
    })
    .join('\n');
}

function resolveEnvString(value, env = process.env) {
  const raw = String(value ?? '');
  if (!raw.includes('${')) return raw;
  return raw.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => {
    if (Object.hasOwn(env, name) && env[name] !== undefined) {
      return String(env[name]);
    }
    return match;
  });
}

/**
 * 运行时把 `${ENV_VAR}` 占位符解析为环境变量值（不回写磁盘）。
 */
export function resolveEnvSecrets(modelConfig, env = process.env) {
  if (!modelConfig || typeof modelConfig !== 'object') return modelConfig;
  return {
    ...modelConfig,
    apiKey: resolveEnvString(modelConfig.apiKey || '', env),
    apiSecret: resolveEnvString(modelConfig.apiSecret || '', env),
    wxApiKey: resolveEnvString(modelConfig.wxApiKey || '', env),
    customHeaders: resolveEnvString(modelConfig.customHeaders || '', env)
  };
}

function normalizeModel(input) {
  const model = {
    id: input.id || crypto.randomUUID(),
    name: String(input.name || '').trim(),
    // 接口类型：openai = OpenAI 兼容 /chat/completions；copilot = 直连 Copilot 平台 /api/v1/copilot/prompt；codebuddy = WorkBuddy 流式接口
    adapter: input.adapter || 'openai',
    baseUrl: String(input.baseUrl || '').trim(),
    model: String(input.model || '').trim(),
    apiKey: String(input.apiKey || ''),
    apiSecret: String(input.apiSecret || ''),
    authType: input.authType || defaults.authType,
    timeoutMs: Number(input.timeoutMs || defaults.timeoutMs),
    maxTokens: Number(input.maxTokens || defaults.maxTokens),
    temperature: Number(input.temperature ?? defaults.temperature),
    enabled: input.enabled ?? defaults.enabled,
    thinkingLevel: String(input.thinkingLevel || ''),
    isDefaultJudge: Boolean(input.isDefaultJudge),
    // ---- 院内 Copilot 直连专用（鉴权与场景路由全部走请求头）----
    hospitalSOID: String(input.hospitalSOID || ''),
    wxUserId: String(input.wxUserId || ''),
    wxBizCode: String(input.wxBizCode || 'WiNEX_PACS'),
    wxApiKey: String(input.wxApiKey || ''),
    traceId: String(input.traceId || ''),
    customHeaders: String(input.customHeaders || ''),
    // 兼容旧配置字段（直连映射未使用）
    systemSourceNo: String(input.systemSourceNo || 'UIS'),
    sceneCode: String(input.sceneCode || ''),
    traceNo: String(input.traceNo || ''),
    traceName: String(input.traceName || '')
  };

  if (!model.name) throw new Error('模型名称不能为空');
  if (!['openai', 'copilot', 'codebuddy'].includes(model.adapter)) throw new Error('接口类型不支持');
  if (!model.baseUrl) throw new Error('接口地址不能为空');
  if (['openai', 'codebuddy'].includes(model.adapter) && !model.model) throw new Error('模型标识不能为空');
  if (!['bearer', 'api-key', 'none'].includes(model.authType)) {
    throw new Error('鉴权方式不支持');
  }
  if (!Number.isFinite(model.timeoutMs) || model.timeoutMs <= 0) {
    throw new Error('超时时间必须大于 0');
  }
  if (!Number.isFinite(model.maxTokens) || model.maxTokens <= 0) {
    throw new Error('最大输出长度必须大于 0');
  }
  if (!Number.isFinite(model.temperature) || model.temperature < 0) {
    throw new Error('temperature 不能小于 0');
  }
  return model;
}

export function maskModel(model) {
  return {
    ...model,
    apiKey: maskSecret(model.apiKey),
    apiSecret: maskSecret(model.apiSecret),
    wxApiKey: maskSecret(model.wxApiKey),
    customHeaders: maskCustomHeaders(model.customHeaders)
  };
}

export async function loadModels(dataDir) {
  const parsed = await readJsonFile(modelFile(dataDir), []);
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalizeModel);
}

export async function saveModels(dataDir, models) {
  const normalized = models.map(normalizeModel);
  await writeJsonFile(modelFile(dataDir), normalized);
  return normalized;
}

export async function upsertModel(dataDir, input) {
  const models = await loadModels(dataDir);
  const index = models.findIndex(item => item.id === input.id);
  const mergedInput = index >= 0
    ? {
        ...input,
        apiKey: input.apiKey === '' ? models[index].apiKey : input.apiKey,
        apiSecret: input.apiSecret === '' ? models[index].apiSecret : input.apiSecret,
        wxApiKey: input.wxApiKey === '' ? models[index].wxApiKey : input.wxApiKey
      }
    : input;
  const normalized = normalizeModel(mergedInput);
  if (index >= 0) {
    models[index] = normalized;
  } else {
    models.push(normalized);
  }
  await saveModels(dataDir, models);
  return normalized;
}

export async function deleteModel(dataDir, id) {
  const models = await loadModels(dataDir);
  const next = models.filter(item => item.id !== id);
  await saveModels(dataDir, next);
  return next.length !== models.length;
}
