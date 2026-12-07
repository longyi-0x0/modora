import { anthropicPayload, normalizeAnthropic } from "./adapters/anthropic-messages.js";
import { normalizeOpenAi, openAiPayload } from "./adapters/openai-chat-completions.js";
import { imageRequest, normalizeImages } from "./adapters/openai-images.js";
import { geminiRequest, normalizeGemini } from "./adapters/gemini.js";
import { responsesRequest, normalizeResponses } from "./adapters/openai-responses.js";
import { generationOptions, generationResult, imageOptions, validateChatParts } from "./content.js";
import { streamGeneration } from "./generation-stream.js";
import { normalizeConfig } from "./config.js";
import { publicProviders, resolveModel, runtimeError } from "./model-resolver.js";
import { isAnthropic, providerHeaders, providerRoute, redactCredential } from "./provider-connection.js";
import { GEMINI, IMAGES, RESPONSES } from "./protocols.js";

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
      if (["chat", "chatStream", "image", "imageStream", "generate", "generateStream"].includes(message.type)) {
        const streaming = message.type.endsWith("Stream");
        const task = streaming ? message.type.slice(0, -"Stream".length) : message.type;
        const generation = task === "generate" ? generationOptions(message.options) : null;
        const imageInput = task === "chat" ? validateChatParts(message.options?.messages) :
          task === "image" ? Boolean(imageOptions(message.options).image) : generation.hasImage;
        const output = task === "generate" ? generation.outputModalities : [];
        enforceRateLimit(config, origin, requestTimes, siteRequestTimes);
        if (modelSource) {
          if (imageInput || task === "image" || output.includes("image")) {
            throw runtimeError("UNSUPPORTED_FEATURE", "此宿主目前仅支持文本对话。");
          }
          if (generation) {
            const result = await modelSource.request({
              type: streaming ? "chatStream" : "chat", options: {
                model: generation.model, maxOutputTokens: generation.maxOutputTokens,
                messages: [{ role: "user", content: generation.input.map((part) => part.text).join("") }]
              }
            }, config.limits, origin, context);
            return streaming ? { chunks: result.chunks.map(chatGenerationChunk) } : chatGeneration(result);
          }
          if (Array.isArray(message.options?.messages) &&
              message.options.messages.some((entry) => Array.isArray(entry?.content))) {
            message = { ...message, options: { ...message.options, messages: message.options.messages.map((entry) =>
              Array.isArray(entry?.content) ? { ...entry, content: entry.content.map((part) => part.text).join("") } : entry) } };
          }
          return modelSource.request(message, config.limits, origin, context);
        }
        const credentials = settings ? settings.credentials : await readCredentials();
        return requestModel(message, resolveModel(config, message.options?.model, {
          task, input: imageInput ? "image" : undefined, output, streaming
        }), credentials, config.limits, {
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
  let options = { ...message.options };
  const apiKey = Object.hasOwn(credentials, provider.id) && credentials[provider.id];
  if (!apiKey) {
    throw runtimeError("PROVIDER_NOT_CONFIGURED", `Provider 未配置 API Key: ${provider.name}`);
  }
  await ensureEndpointAccess(endpoint);

  const apiType = model.apiType || provider.apiType;
  const anthropic = isAnthropic(apiType);
  const image = message.type === "image" || message.type === "imageStream";
  const generic = message.type === "generate" || message.type === "generateStream";
  const streaming = message.type.endsWith("Stream");
  const native = apiType === GEMINI || apiType === RESPONSES;
  if ((!image && !generic && (apiType === IMAGES || native)) ||
      (image && apiType !== IMAGES && !native) || (streaming && apiType === IMAGES)) {
    throw runtimeError("UNSUPPORTED_FEATURE", "所选模型接口不支持此任务。");
  }
  if (anthropic && options.responseFormat?.type === "json_object") {
    throw runtimeError("UNSUPPORTED_RESPONSE_FORMAT", "当前模型接口不支持 JSON Object 输出");
  }

  if (generic) options = generationOptions(options);
  if (image && native) {
    imageOptions(options);
    const { prompt, image: inputImage, size } = options;
    options = generationOptions({
      input: [{ type: "text", text: prompt }, ...(inputImage ? [inputImage] : [])],
      outputModalities: ["image"], size
    });
  }
  if (generic && !native && apiType !== IMAGES) {
    const content = options.hasImage ? options.input : options.input.map((part) => part.text).join("");
    options = { ...options, messages: [{ role: "user", content }] };
  }
  if (generic && apiType === IMAGES) {
    const images = options.input.filter((part) => part.type === "image");
    if (images.length > 1) throw runtimeError("UNSUPPORTED_FEATURE", "此图片接口目前支持单张参考图。");
    options = { ...options, prompt: options.input.filter((part) => part.type === "text").map((part) => part.text).join("\n"), image: images[0] };
  }
  const maxOutput = Number(limits.maxOutputTokens) || 8192;
  if (Number.isFinite(options.maxOutputTokens) && options.maxOutputTokens > maxOutput) {
    options.maxOutputTokens = maxOutput;
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(Number(limits.requestTimeoutMs) || 120000, 600000);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  try {
    const request = apiType === IMAGES ? imageRequest(options, model) : apiType === GEMINI ?
      geminiRequest(options, model, streaming) : apiType === RESPONSES ? responsesRequest(options, model, streaming) : {
      path: anthropic ? "messages" : "chat/completions",
      contentType: "application/json",
      body: JSON.stringify({
        ...(anthropic ? anthropicPayload(options, model) : openAiPayload(options, model)),
        stream: streaming
      })
    };
    const url = providerRoute(endpoint, request.path, apiType, {
      legacy: Boolean(model.url)
    });
    if (apiType === GEMINI && streaming) url.searchParams.set("alt", "sse");
    const response = await fetchProvider(url.href, {
      method: "POST", signal: requestSignal, redirect: "error",
      headers: { ...(request.contentType && { "Content-Type": request.contentType }), ...providerHeaders(apiType, apiKey) },
      body: request.body
    });
    if (!response.ok) throw await providerResponseError(response);
    if (native) {
      if (streaming) return await streamGeneration(response, apiType, options.outputModalities, onChunk);
      const result = apiType === GEMINI ? normalizeGemini(await response.json()) : normalizeResponses(await response.json());
      return generationResult(result, options.outputModalities);
    }
    if (apiType === IMAGES) {
      const result = normalizeImages(await response.json());
      return generic ? generationResult(result, options.outputModalities) : result;
    }
    if (!streaming) {
      const body = await response.json();
      const result = anthropic ? normalizeAnthropic(body) : normalizeOpenAi(body);
      return generic ? chatGeneration(result) : result;
    }
    if (generic) {
      const result = await streamResponse(response, anthropic ? parseAnthropicEvent : parseOpenAiEvent,
        onChunk && ((chunk) => onChunk(chatGenerationChunk(chunk))));
      return onChunk ? result : { chunks: result.chunks.map(chatGenerationChunk) };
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

function chatGeneration(response) {
  return generationResult({
    id: response.id, finishReason: response.finishReason,
    content: response.message?.content ? [{ type: "text", text: response.message.content }] : []
  }, ["text"]);
}

function chatGenerationChunk(chunk) {
  return chunk.type === "done" ? { type: "done", response: chatGeneration(chunk.response) } : chunk;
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
