import { resolveEnvSecrets } from './configStore.js';

/** 把 fetch 的网络层错误翻译成能指导操作的提示，而不是只抛出 "fetch failed" */
function describeCallError(error, target, durationMs) {
  if (error?.name === 'AbortError') {
    return `接口调用超时（已等待 ${Math.round(durationMs / 1000)} 秒）`;
  }
  const code = error?.cause?.code || '';
  const message = String(error?.message || '');
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || /fetch failed/i.test(message)) {
    return `无法连接 ${target || '模型服务'}（${code || 'connect failed'}）：请确认该服务已启动、地址与端口正确`;
  }
  return message || '调用失败';
}

export async function callChatModel(rawConfig, prompt, options = {}) {
  const modelConfig = resolveEnvSecrets(rawConfig);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutMs = Number(options.timeoutMs || modelConfig.timeoutMs || 30000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = { 'content-type': 'application/json' };
    if (modelConfig.authType === 'bearer' && modelConfig.apiKey) {
      headers.authorization = `Bearer ${modelConfig.apiKey}`;
    }
    if (modelConfig.authType === 'api-key' && modelConfig.apiKey) {
      headers['x-api-key'] = modelConfig.apiKey;
    }
    if (modelConfig.apiSecret) {
      headers['x-api-secret'] = modelConfig.apiSecret;
    }
    Object.assign(headers, parseCustomHeaders(modelConfig.customHeaders));

    const body = {
      model: modelConfig.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: Number(options.temperature ?? modelConfig.temperature ?? 0.1),
      stream: false,
      max_tokens: Number(options.maxTokens || modelConfig.maxTokens || 2000)
    };
    const thinking = resolveThinking(modelConfig);
    if (thinking) {
      body.thinking = thinking;
    }

    const response = await fetch(resolveChatCompletionsUrl(modelConfig.baseUrl), {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(body)
    });
    const rawText = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        outputText: '',
        rawResponse: rawText,
        durationMs: Date.now() - startedAt,
        error: `模型接口返回 ${response.status}${extractApiError(rawText)}`
      };
    }
    const parsed = safeJson(rawText);
    const message = parsed?.choices?.[0]?.message;
    // 只认真正的正文；不要用 rawText 兜底，否则正文为空时会把整个接口 JSON 当成结果返回
    const picked = message?.content ?? parsed?.choices?.[0]?.text ?? parsed?.data?.text;
    const trimmed = String(picked || '').trim();
    if (!trimmed) {
      if (message?.reasoning_content) {
        return {
          ok: false,
          outputText: '',
          rawResponse: rawText,
          durationMs: Date.now() - startedAt,
          error: '模型只返回思考内容、正文为空（max_tokens 可能被推理占满，请调大「最大输出长度」）'
        };
      }
      if (!parsed) {
        // 响应不是标准 JSON（部分网关直接返回纯文本），退化为原文
        return {
          ok: true,
          outputText: String(rawText || '').trim(),
          rawResponse: rawText,
          durationMs: Date.now() - startedAt,
          error: ''
        };
      }
      return {
        ok: false,
        outputText: '',
        rawResponse: rawText,
        durationMs: Date.now() - startedAt,
        error: '模型返回内容为空'
      };
    }
    return {
      ok: true,
      outputText: trimmed,
      rawResponse: rawText,
      durationMs: Date.now() - startedAt,
      error: ''
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    return {
      ok: false,
      outputText: '',
      rawResponse: '',
      durationMs,
      error: describeCallError(error, modelConfig.baseUrl, durationMs)
    };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveChatCompletionsUrl(baseUrl) {
  const value = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!value) throw new Error('模型接口地址不能为空');
  if (/\/chat\/completions$/i.test(value)) return value;
  return `${value}/chat/completions`;
}

/**
 * 解析是否需要在请求体里带 thinking 参数。
 * - 显式配置 thinkingLevel 时按其取值（low / high / max / disabled / 空=不传）。
 * - 未配置时：仅对 DeepSeek 官方接口默认关闭思考；其他网关一律不传，
 *   避免不支持该参数的网关直接返回 400。
 */
function resolveThinking(modelConfig) {
  const level = String(modelConfig.thinkingLevel || '').trim();
  if (level === 'none' || level === 'off') return null;
  if (level) return { type: level };
  if (/api\.deepseek\.com/i.test(modelConfig.baseUrl || '')) return { type: 'disabled' };
  return null;
}

function extractApiError(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    const message = parsed?.error?.message || parsed?.message || parsed?.error;
    if (typeof message === 'string' && message.trim()) {
      return `：${message.trim().slice(0, 180)}`;
    }
  } catch {
    // 忽略
  }
  return '';
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ============================== 院内 Copilot 直连接口适配 ==============================

/**
 * 直连 Copilot 平台：POST {地址}/api/v1/copilot/prompt
 * - 场景由请求头 `wx-scene-code` 选择（不放在请求体里）
 * - 请求体只带 `hospitalSOID` 与 `parameters`（值为替换好变量后的完整提示词字符串）
 * - 响应 `{ success: true, message, data: { text: "<JSON 字符串>" } }`
 * - 成功判据是 `success === true`（不是 code == "OK"），data.text 需二次解析
 */
export const COPILOT_SCENE_PARAM = {
  SPEECH_TO_TEXT: 'speech_to_text',
  VOICE_REPORT_GENERATE: 'ai_report_generation',
  MULTI_TEMPLATE_CONTENT_DEDUPLICATE: 'multi_template_content_deduplicate'
};

export const COPILOT_SCENE_LABEL = {
  SPEECH_TO_TEXT: '语音文本修正',
  VOICE_REPORT_GENERATE: '报告生成',
  MULTI_TEMPLATE_CONTENT_DEDUPLICATE: '多模板合并去重'
};

export function resolveCopilotUrl(baseUrl) {
  const value = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!value) throw new Error('接口地址不能为空');
  if (/\/copilot\/prompt$/i.test(value)) return value;
  if (/\/api\/v1$/i.test(value)) return `${value}/copilot/prompt`;
  return `${value}/api/v1/copilot/prompt`;
}

/** 解析「每行 Key: Value」形式的自定义请求头 */
export function parseCustomHeaders(text) {
  const headers = {};
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf(':');
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key) headers[key] = value;
  }
  return headers;
}

// v0.3.11 提供标准化报告对；缺省时继续读取旧流水线，格式错误则明确告知。
function extractGateComparison(payload, finalText) {
  const comparison = payload.reportCompare;
  if (comparison == null) {
    const stage = Array.isArray(payload.pipeline) ? payload.pipeline.find(step => step.stage === 'REPORT_CHECK') : null;
    const upstream = typeof stage?.response === 'string' ? safeJson(stage.response) : stage?.response;
    return { reportCompare: null, reportCompareError: '', comparisonSource: 'pipeline',
      beforeReportText: upstream?.success === false ? '' : (typeof upstream?.data?.text === 'string' ? upstream.data.text : '') };
  }
  const valid = report => report && !Array.isArray(report) && typeof report.findings === 'string'
    && !!report.findings.trim() && typeof report.conclusion === 'string';
  if (!valid(comparison.draft) || !valid(comparison.final) || typeof comparison.changed !== 'boolean') {
    return { reportCompare: null, reportCompareError: '门禁 reportCompare 格式无效', beforeReportText: '', comparisonSource: 'reportCompare' };
  }
  const reportCompare = { changed: comparison.changed,
    draft: { findings: comparison.draft.findings, conclusion: comparison.draft.conclusion },
    final: { findings: comparison.final.findings, conclusion: comparison.final.conclusion } };
  const fence = finalText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const final = safeJson(fence ? fence[1] : finalText);
  const findings = final?.findingsText ?? final?.findings;
  const conclusion = final?.conclusionText ?? final?.conclusion;
  const consistent = typeof findings === 'string' && typeof conclusion === 'string'
    && findings.trim() === reportCompare.final.findings.trim() && conclusion.trim() === reportCompare.final.conclusion.trim();
  return { reportCompare, beforeReportText: JSON.stringify(reportCompare.draft), comparisonSource: 'reportCompare',
    reportCompareError: consistent ? '' : '门禁 reportCompare.final 与实际返回报告不一致，不能评价改进' };
}

export async function callCopilotModel(rawConfig, prompt, options = {}) {
  const modelConfig = resolveEnvSecrets(rawConfig);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutMs = Number(options.timeoutMs || modelConfig.timeoutMs || 60000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const sceneCode = options.sceneCode || modelConfig.sceneCode || 'SPEECH_TO_TEXT';
    const paramKey = COPILOT_SCENE_PARAM[sceneCode];
    if (!paramKey) throw new Error(`不支持的 sceneCode：${sceneCode}`);

    // 鉴权与场景路由全部通过请求头传递
    const headers = {
      'Content-Type': 'application/json',
      'wx-user-id': String(modelConfig.wxUserId || ''),
      'wx-biz-code': String(modelConfig.wxBizCode || 'WiNEX_PACS'),
      'wx-scene-code': sceneCode,
      'wx-api-key': String(modelConfig.wxApiKey || modelConfig.apiKey || ''),
      'CPT_TRACE_ID': String(modelConfig.traceId || '')
    };
    Object.assign(headers, parseCustomHeaders(modelConfig.customHeaders));

    // 请求体只包含 hospitalSOID 与 parameters
    const body = {
      hospitalSOID: String(modelConfig.hospitalSOID || ''),
      parameters: { [paramKey]: String(prompt ?? '') }
    };
    // 旧版门禁使用请求体关联；v0.3.9 同时要求两步使用相同 CPT_TRACE_ID。
    if (options.gateContext) {
      headers.CPT_TRACE_ID = String(options.gateContext.traceId || '').trim();
      for (const key of ['systemSourceNo', 'traceId']) {
        body[key] = String(options.gateContext[key] || '').trim();
      }
      for (const key of ['hospitalSOID', 'systemSourceNo', 'traceId']) {
        if (!body[key].trim()) throw new Error(`门禁请求缺少 ${key}`);
      }
    }

    const response = await fetch(resolveCopilotUrl(modelConfig.baseUrl), {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(body)
    });
    const rawText = await response.text();
    const durationMs = Date.now() - startedAt;
    const httpStatus = response.status;

    if (!response.ok) {
      return {
        ok: false, httpStatus, stage: '传输失败', outputText: '', rawResponse: rawText, durationMs,
        error: `接口返回 HTTP ${httpStatus}${extractApiError(rawText)}`
      };
    }

    const parsed = safeJson(rawText);
    if (!parsed) {
      return {
        ok: false, httpStatus, stage: '响应解析失败', outputText: '', rawResponse: rawText, durationMs,
        error: `响应不是合法 JSON：${String(rawText).slice(0, 160)}`
      };
    }

    // 直连成功判据是 success === true
    if (parsed.success !== true) {
      return {
        ok: false, httpStatus, stage: '平台业务失败', outputText: '', rawResponse: rawText, durationMs,
        error: `平台返回 success=${JSON.stringify(parsed.success ?? null)}${parsed.message ? `：${parsed.message}` : ''}`
      };
    }
    if (!parsed.data) {
      return { ok: false, httpStatus, stage: '结果无效', outputText: '', rawResponse: rawText, durationMs, error: '响应 data 为空' };
    }

    // data.text 是 JSON 字符串（上层二次解析）；也兼容 data 直接为对象或未包装的纯文本
    let text = parsed.data.text;
    if (text === undefined || text === null) {
      if (typeof parsed.data === 'string') text = parsed.data;
      else text = JSON.stringify(parsed.data);
    }
    if (typeof text !== 'string') text = String(text);
    const trimmed = text.trim();
    if (!trimmed) {
      return { ok: false, httpStatus, stage: '结果无效', outputText: '', rawResponse: rawText, durationMs, error: '响应 data.text 为空' };
    }
    return { ok: true, httpStatus, stage: '成功', outputText: trimmed, rawResponse: rawText, durationMs, error: '',
      ...(options.gateContext ? { gate: parsed.gate ?? parsed.data.gate ?? null,
        ...extractGateComparison(parsed, trimmed) } : {}) };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    return {
      ok: false, httpStatus: 0, stage: '传输失败', outputText: '', rawResponse: '', durationMs,
      error: describeCallError(error, modelConfig.baseUrl, durationMs)
    };
  } finally {
    clearTimeout(timer);
  }
}

// ============================== WorkBuddy / CodeBuddy 账号接口适配 ==============================

export function resolveCodeBuddyUrl(baseUrl) {
  const value = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!value) throw new Error('模型接口地址不能为空');
  if (/\/chat\/completions$/i.test(value)) return value;
  if (/\/v2$/i.test(value)) return `${value}/chat/completions`;
  return `${value}/v2/chat/completions`;
}

function pickSseDelta(payload) {
  try {
    const parsed = JSON.parse(payload);
    const choice = parsed?.choices?.[0];
    const delta = choice?.delta || {};
    return {
      content: typeof delta.content === 'string' ? delta.content : '',
      reasoning: typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '',
      finish: choice?.finish_reason || ''
    };
  } catch {
    return { content: '', reasoning: '', finish: '' };
  }
}

export async function callCodeBuddyModel(rawConfig, prompt, options = {}) {
  const modelConfig = resolveEnvSecrets(rawConfig);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutMs = Number(options.timeoutMs || modelConfig.timeoutMs || 300000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const apiKey = String(modelConfig.apiKey || '');
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      'x-api-key': apiKey
    };
    Object.assign(headers, parseCustomHeaders(modelConfig.customHeaders));

    const messages = [];
    // 该接口要求消息数组里必须有 system 角色，缺失时自行补齐
    messages.push({ role: 'system', content: String(options.systemPrompt || 'You are a helpful assistant.') });
    messages.push({ role: 'user', content: String(prompt ?? '') });

    const body = {
      model: modelConfig.model,
      messages,
      stream: true,
      temperature: Number(options.temperature ?? modelConfig.temperature ?? 0.3),
      max_tokens: Number(options.maxTokens || modelConfig.maxTokens || 4000)
    };

    const response = await fetch(resolveCodeBuddyUrl(modelConfig.baseUrl), {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const rawText = await response.text();
      return {
        ok: false,
        outputText: '',
        rawResponse: rawText,
        durationMs: Date.now() - startedAt,
        error: `模型接口返回 ${response.status}${extractApiError(rawText)}`
      };
    }

    // 逐块读取 SSE，拼接正文
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason = '';
    const rawChunks = [];

    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        if (rawChunks.length < 200) rawChunks.push(payload);
        const delta = pickSseDelta(payload);
        if (delta.content) content += delta.content;
        if (delta.reasoning) reasoning += delta.reasoning;
        if (delta.finish) finishReason = delta.finish;
      }
    }

    const text = content.trim();
    const rawResponse = rawChunks.join('\n');
    if (!text) {
      if (reasoning.trim()) {
        return {
          ok: false,
          outputText: '',
          rawResponse,
          durationMs: Date.now() - startedAt,
          error: '模型只返回思考内容、正文为空（max_tokens 可能被推理占满，请调大「最大输出长度」）'
        };
      }
      return {
        ok: false,
        outputText: '',
        rawResponse,
        durationMs: Date.now() - startedAt,
        error: '模型返回内容为空'
      };
    }
    return {
      ok: true,
      outputText: text,
      rawResponse,
      durationMs: Date.now() - startedAt,
      finishReason,
      error: ''
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    return {
      ok: false,
      outputText: '',
      rawResponse: '',
      durationMs,
      error: describeCallError(error, modelConfig.baseUrl, durationMs)
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 统一模型调用入口：按 adapter 分发。
 * - openai    （默认）：OpenAI 兼容 /chat/completions
 * - copilot         ：直连 Copilot 平台 /api/v1/copilot/prompt
 * - codebuddy       ：WorkBuddy / CodeBuddy 账号接口（仅支持流式）
 */
export function callModel(modelConfig, prompt, options = {}) {
  const adapter = String(modelConfig?.adapter || 'openai');
  if (adapter === 'copilot') {
    return callCopilotModel(modelConfig, prompt, options);
  }
  if (adapter === 'codebuddy') {
    return callCodeBuddyModel(modelConfig, prompt, options);
  }
  return callChatModel(modelConfig, prompt, options);
}
