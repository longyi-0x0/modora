import { anthropicPayload, normalizeAnthropic } from "./adapters/anthropic-messages.js";
import { normalizeOpenAi, openAiPayload } from "./adapters/openai-chat-completions.js";
import { normalizeConfig } from "./config.js";
import { publicProviders, resolveModel, runtimeError } from "./model-resolver.js";
import { isAnthropic, providerHeaders, providerRoute, redactCredential } from "./provider-connection.js";

export function createRuntime({
  readConfig, readCredentials, readSettings, ensureEndpointAccess, fetch: fetchProvider, modelSource,
  isAuthorized = (config, origin) => config.authorizedOrigins.includes(origin)
}) {
  const requestTimes = [];
  const siteRequestTimes = new Map();

  return {
    async handleRequest(message, origin, context) {
      const settings = readSettings ? await readSettings() : null;
      const config = normalizeConfig(settings ? settings.config : await readConfig?.());
      if (!isAuthorized(config, origin, context)) {
        throw runtimeError("SITE_NOT_AUTHORIZED", `当前网站未授权: ${origin}`);
      }
      if (message.type === "list") return modelSource ? modelSource.list(origin, context) : publicProviders(config);
      if (message.type === "chat" || message.type === "stream") {
        enforceRateLimit(config, origin, requestTimes, siteRequestTimes);
        if (modelSource) return modelSource.request(message, config.limits, origin, context);
        const credentials = settings ? settings.credentials : await readCredentials();
        return requestModel(message, resolveModel(config, message.options?.model), credentials, config.limits, {
          ensureEndpointAccess, fetch: fetchProvider, signal: context?.signal, onChunk: context?.onChunk
        });
      }
      throw runtimeError("RUNTIME_UNAVAILABLE", "未知运行时请求");
    }
  };
}

export async function requestModel(message, { provider, model, endpoint }, credentials, limits, {
  ensureEndpointAccess, fetch: fetchProvider, signal, onChunk
}) {
  const options = { ...message.options };
  const apiKey = Object.hasOwn(credentials, provider.id) && credentials[provider.id];
  if (!apiKey) {
    throw runtimeError("PROVIDER_NOT_CONFIGURED", `Provider 未配置 API Key: ${provider.name}`);
  }
  await ensureEndpointAccess(endpoint);

  const maxOutput = Number(limits.maxOutputTokens) || 8192;
  if (Number.isFinite(options.maxOutputTokens) && options.maxOutputTokens > maxOutput) {
    options.maxOutputTokens = maxOutput;
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(Number(limits.requestTimeoutMs) || 120000, 600000);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  try {
    const anthropic = isAnthropic(provider.apiType);
    const url = providerRoute(endpoint, anthropic ? "messages" : "chat/completions", provider.apiType, {
      legacy: Boolean(model.url)
    });
    const response = await fetchProvider(url.href, {
      method: "POST", signal: requestSignal, redirect: "error",
      headers: { "Content-Type": "application/json", ...providerHeaders(provider.apiType, apiKey) },
      body: JSON.stringify({
        ...(anthropic ? anthropicPayload(options, model) : openAiPayload(options, model)),
        stream: message.type === "stream"
      })
    });
    if (!response.ok) throw await providerResponseError(response);
    if (message.type === "chat") {
      const body = await response.json();
      return anthropic ? normalizeAnthropic(body) : normalizeOpenAi(body);
    }
    return await streamResponse(response, anthropic ? parseAnthropicEvent : parseOpenAiEvent, onChunk);
  } catch (error) {
    if (error.name === "AbortError") {
      throw runtimeError("REQUEST_TIMEOUT", "模型请求超时", true);
    }
    throw normalizeProviderError(error, apiKey);
  } finally {
    clearTimeout(timeout);
  }
}

async function streamResponse(response, parseEvent, onChunk) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let finalResponse;
  let completed = false;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = done ? "" : events.pop();
      for (const event of events) {
        completed ||= event.split(/\r?\n/).some((line) => line.startsWith("data:") && line.slice(5).trim() === "[DONE]");
        for (const chunk of parseEvent(event)) {
          if (chunk.type === "done") {
            finalResponse = chunk.response;
            completed = true;
          } else {
            if (chunk.type === "text_delta") text += chunk.text;
            if (onChunk) await onChunk(chunk);
            else chunks.push(chunk);
          }
        }
      }
      if (done) break;
    }
    if (onChunk && !completed) throw runtimeError("PROVIDER_ERROR", "模型流意外中断", true);
    const final = { type: "done", response: {
      id: finalResponse?.id || crypto.randomUUID(),
      message: { role: "assistant", content: text || null },
      finishReason: finalResponse?.finishReason || "stop"
    } };
    if (onChunk) return await onChunk(final);
    return { chunks: [...chunks, final] };
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function parseOpenAiEvent(event) {
  const line = event.split("\n").find((item) => item.startsWith("data:"));
  if (!line) return [];
  const value = line.slice(5).trim();
  if (value === "[DONE]") return [];
  try {
    const data = JSON.parse(value);
    const delta = data.choices?.[0]?.delta || {};
    const result = [];
    if (delta.content) result.push({ type: "text_delta", text: delta.content });
    if (delta.tool_calls?.length) {
      for (const call of delta.tool_calls) {
        result.push({
          type: "tool_call_delta",
          toolCall: {
            id: call.id,
            name: call.function?.name,
            arguments: call.function?.arguments
          }
        });
      }
    }
    const finishReason = data.choices?.[0]?.finish_reason;
    if (finishReason) {
      result.push({
        type: "done",
        response: {
          id: data.id || crypto.randomUUID(),
          message: { role: "assistant", content: null },
          finishReason: normalizeOpenAi({ choices: data.choices }).finishReason
        }
      });
    }
    return result;
  } catch {
    return [];
  }
}

function parseAnthropicEvent(event) {
  const dataLine = event.split("\n").find((item) => item.startsWith("data:"));
  if (!dataLine) return [];
  try {
    const data = JSON.parse(dataLine.slice(5));
    if (data.type === "content_block_delta" && data.delta?.text) {
      return [{ type: "text_delta", text: data.delta.text }];
    }
    if (data.type === "message_stop") {
      return [{ type: "done" }];
    }
    return [];
  } catch {
    return [];
  }
}

async function providerResponseError(response) {
  let detail = "Provider 请求失败";
  try {
    const body = await response.json();
    detail = body.error?.message || body.message || detail;
  } catch {
    // ignore parse failure
  }
  const error = new Error(detail);
  error.code =
    response.status === 401
      ? "PROVIDER_AUTH_FAILED"
      : response.status === 429
        ? "RATE_LIMITED"
        : "PROVIDER_ERROR";
  return error;
}

function normalizeProviderError(error, apiKey) {
  if (error.name === "LLMError") return error;
  return runtimeError(
    error.code || "PROVIDER_ERROR",
    redactCredential(error.message, apiKey) || "Provider 请求失败",
    error.code === "RATE_LIMITED" || error.code === "PROVIDER_ERROR"
  );
}

function enforceRateLimit(config, origin, requestTimes, siteRequestTimes) {
  const now = Date.now();
  while (requestTimes[0] < now - 60000) requestTimes.shift();
  const site = siteRequestTimes.get(origin) || [];
  while (site[0] < now - 60000) site.shift();
  if (requestTimes.length >= Number(config.limits.globalPerMinute)) {
    throw runtimeError("RATE_LIMITED", "已达到全局每分钟请求限制", true);
  }
  if (site.length >= Number(config.limits.sitePerMinute)) {
    throw runtimeError("RATE_LIMITED", "已达到当前网站每分钟请求限制", true);
  }
  requestTimes.push(now);
  site.push(now);
  siteRequestTimes.set(origin, site);
}
