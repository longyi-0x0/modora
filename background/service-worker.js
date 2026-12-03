importScripts(
  "../storage/config-storage.js",
  "../runtime/model-resolver.js",
  "../adapters/openai-chat-completions.js",
  "../adapters/anthropic-messages.js"
);

const requestTimes = [];
const siteRequestTimes = new Map();

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.source !== "modora-page") return false;
  handleMessage(message, sender)
    .then((response) => sendResponse({ ok: true, response }))
    .catch((error) => sendResponse({ ok: false, error: serializeError(error) }));
  return true;
});

async function handleMessage(message, sender) {
  const config = await ModoraStorage.readConfig();
  const origin = getOrigin(sender);
  if (!config.authorizedOrigins.includes(origin)) {
    throw ModoraRuntime.runtimeError("SITE_NOT_AUTHORIZED", `当前网站未授权: ${origin}`);
  }
  if (message.type === "list") return ModoraRuntime.publicProviders(config);
  if (message.type === "chat" || message.type === "stream") {
    return executeRequest(message, config, origin);
  }
  throw ModoraRuntime.runtimeError("RUNTIME_UNAVAILABLE", "未知运行时请求");
}

async function executeRequest(message, config, origin) {
  enforceRateLimit(config, origin);
  const options = message.options || {};
  const { provider, model } = ModoraRuntime.resolveModel(config, options.model);
  const credentials = await ModoraStorage.readCredentials();
  const apiKey = credentials[provider.id];
  if (!apiKey) {
    throw ModoraRuntime.runtimeError("PROVIDER_NOT_CONFIGURED", `Provider 未配置 API Key: ${provider.name}`);
  }
  await ensureHostPermission(model.url);

  const maxOutput = Number(config.limits.maxOutputTokens) || 8192;
  if (Number.isFinite(options.maxOutputTokens) && options.maxOutputTokens > maxOutput) {
    options.maxOutputTokens = maxOutput;
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(Number(config.limits.requestTimeoutMs) || 120000, 600000);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const apiType = String(provider.apiType || "").toLowerCase();
    if (apiType.includes("anthropic")) {
      return await requestAnthropic(message, options, model, apiKey, controller.signal);
    }
    return await requestOpenAi(message, options, model, apiKey, controller.signal);
  } catch (error) {
    if (error.name === "AbortError") {
      throw ModoraRuntime.runtimeError("REQUEST_TIMEOUT", "模型请求超时", true);
    }
    throw normalizeProviderError(error);
  } finally {
    clearTimeout(timeout);
  }
}

async function requestOpenAi(message, options, model, apiKey, signal) {
  const response = await fetch(joinEndpoint(model.url, "chat/completions"), {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      ...ModoraOpenAI.openAiPayload(options, model),
      stream: message.type === "stream"
    })
  });
  if (!response.ok) throw await providerResponseError(response);
  if (message.type === "chat") return ModoraOpenAI.normalizeOpenAi(await response.json());
  return streamResponse(response, parseOpenAiEvent);
}

async function requestAnthropic(message, options, model, apiKey, signal) {
  const response = await fetch(joinEndpoint(model.url, "messages"), {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      ...ModoraAnthropic.anthropicPayload(options, model),
      stream: message.type === "stream"
    })
  });
  if (!response.ok) throw await providerResponseError(response);
  if (message.type === "chat") return ModoraAnthropic.normalizeAnthropic(await response.json());
  return streamResponse(response, parseAnthropicEvent);
}

async function streamResponse(response, parseEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const chunks = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() || "";
    for (const event of events) {
      const parsed = parseEvent(event);
      if (parsed?.length) chunks.push(...parsed);
    }
  }
  const text = chunks
    .filter((chunk) => chunk.type === "text_delta")
    .map((chunk) => chunk.text)
    .join("");
  const finalResponse =
    chunks.find((chunk) => chunk.type === "done")?.response ||
    {
      id: crypto.randomUUID(),
      message: { role: "assistant", content: text || null },
      finishReason: "stop"
    };
  return {
    chunks: [
      ...chunks.filter((chunk) => chunk.type !== "done"),
      { type: "done", response: finalResponse }
    ]
  };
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
          finishReason: ModoraOpenAI.normalizeOpenAi({ choices: data.choices }).finishReason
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
      return [];
    }
    return [];
  } catch {
    return [];
  }
}

async function ensureHostPermission(endpoint) {
  let originPattern;
  try {
    originPattern = `${new URL(endpoint).origin}/*`;
  } catch {
    throw ModoraRuntime.runtimeError("PROVIDER_NOT_CONFIGURED", `模型 Endpoint 无效: ${endpoint}`);
  }
  const granted = await chrome.permissions.contains({ origins: [originPattern] });
  if (!granted) {
    throw ModoraRuntime.runtimeError(
      "HOST_PERMISSION_REQUIRED",
      `缺少 Provider Endpoint 网络权限: ${originPattern}`
    );
  }
}

function joinEndpoint(base, suffix) {
  const cleaned = String(base).replace(/\/+$/, "");
  if (cleaned.endsWith(`/${suffix}`) || cleaned.endsWith(suffix)) return cleaned;
  return `${cleaned}/${suffix}`;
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

function normalizeProviderError(error) {
  if (error.name === "LLMError") return error;
  return ModoraRuntime.runtimeError(
    error.code || "PROVIDER_ERROR",
    error.message || "Provider 请求失败",
    error.code === "RATE_LIMITED" || error.code === "PROVIDER_ERROR"
  );
}

function getOrigin(sender) {
  try {
    return new URL(sender.url || sender.tab?.url || "").origin;
  } catch {
    return "null";
  }
}

function enforceRateLimit(config, origin) {
  const now = Date.now();
  while (requestTimes[0] < now - 60000) requestTimes.shift();
  const site = siteRequestTimes.get(origin) || [];
  while (site[0] < now - 60000) site.shift();
  if (requestTimes.length >= Number(config.limits.globalPerMinute)) {
    throw ModoraRuntime.runtimeError("RATE_LIMITED", "已达到全局每分钟请求限制", true);
  }
  if (site.length >= Number(config.limits.sitePerMinute)) {
    throw ModoraRuntime.runtimeError("RATE_LIMITED", "已达到当前网站每分钟请求限制", true);
  }
  requestTimes.push(now);
  site.push(now);
  siteRequestTimes.set(origin, site);
}

function serializeError(error) {
  return {
    name: "LLMError",
    code: error.code || "RUNTIME_UNAVAILABLE",
    message: String(error.message || "运行时错误").replace(/Bearer\s+\S+/gi, "[redacted]"),
    retryable: Boolean(error.retryable)
  };
}
