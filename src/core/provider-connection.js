import { runtimeError } from "./model-resolver.js";
import { ANTHROPIC, GEMINI, IMAGES, OPENAI, RESPONSES } from "./protocols.js";

export { ANTHROPIC, OPENAI };

export function endpointUrl(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
  throw runtimeError("PROVIDER_NOT_CONFIGURED", "请输入有效的 HTTP 或 HTTPS 接口地址。");
}

export function isAnthropic(apiType) {
  return String(apiType).toLowerCase().includes("anthropic");
}

export function providerVendor(url) {
  return ({
    "api.openai.com": "openai",
    "api.anthropic.com": "anthropic",
    "api.deepseek.com": "deepseek",
    "generativelanguage.googleapis.com": "google"
  })[new URL(url).hostname] || "customendpoint";
}

export function providerHeaders(apiType, key) {
  if (apiType === GEMINI) return { "x-goog-api-key": key };
  return isAnthropic(apiType)
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { Authorization: `Bearer ${key}` };
}

export function providerRoute(endpoint, path, apiType, { catalog = false, legacy = false } = {}) {
  const url = endpointUrl(endpoint);
  let base = url.pathname.replace(/\/+$/, "");
  if (catalog || [IMAGES, RESPONSES, GEMINI].includes(apiType)) {
    base = base.replace(/\/(?:chat\/completions|messages|images\/(?:generations|edits)|responses|models\/[^/]+:(?:streamGenerateContent|generateContent))$/, "");
  }
  if (apiType === GEMINI) {
    base = base.replace(/\/models$/, "");
    if (!base) base = "/v1beta";
  }
  if (!legacy && !base && (isAnthropic(apiType) || url.hostname === "api.openai.com")) base = "/v1";
  if (!base.endsWith(`/${path}`)) base += `/${path}`;
  url.pathname = base;
  url.hash = "";
  return url;
}

export function redactCredential(message, apiKey) {
  const text = String(message || "");
  return apiKey ? text.replaceAll(apiKey, "[redacted]") : text;
}

export async function fetchModelCatalog({ endpoint, apiType, apiKey, ensureEndpointAccess, fetch: fetchProvider }) {
  if (!apiKey) throw runtimeError("PROVIDER_NOT_CONFIGURED", "请输入 API Key。");
  const url = providerRoute(endpoint, "models", apiType, { catalog: true });
  await ensureEndpointAccess(url.href);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const models = new Map();
  const cursors = new Set();
  try {
    while (true) {
      const response = await fetchProvider(url.href, {
        headers: providerHeaders(apiType, apiKey), redirect: "error", signal: controller.signal
      });
      if (!response.ok) throw catalogError(response.status);
      const body = await response.json().catch(() => null);
      const entries = apiType === GEMINI ? body?.models : body?.data;
      if (!Array.isArray(entries)) throw catalogError(404);
      for (const item of entries) {
        if (apiType === GEMINI &&
            (!Array.isArray(item?.supportedGenerationMethods) || !item.supportedGenerationMethods.includes("generateContent"))) continue;
        const rawId = apiType === GEMINI ? item?.name : item?.id;
        const id = typeof rawId === "string" ? (apiType === GEMINI ? rawId.replace(/^models\//, "") : rawId).trim() : "";
        if (!id || models.has(id)) continue;
        const name = apiType === GEMINI ? item.displayName : item.display_name;
        models.set(id, {
          id, name: typeof name === "string" && name.trim() ? name : id,
          toolCalling: item.toolCalling === true, vision: item.vision === true,
          ...(Number.isFinite(item.inputTokenLimit) ? { maxInputTokens: item.inputTokenLimit } : {}),
          ...(Number.isFinite(item.outputTokenLimit) ? { maxOutputTokens: item.outputTokenLimit } : {})
        });
      }
      const cursor = apiType === GEMINI ? body.nextPageToken : isAnthropic(apiType) && body.has_more ? body.last_id : undefined;
      if (!cursor && !(isAnthropic(apiType) && body.has_more)) break;
      if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) {
        throw runtimeError("PROVIDER_ERROR", "服务商返回的模型目录分页无效。");
      }
      cursors.add(cursor);
      url.searchParams.set(apiType === GEMINI ? "pageToken" : "after_id", cursor);
    }
    return Array.from(models.values());
  } catch (error) {
    if (error.name === "LLMError") throw error;
    if (error.name === "AbortError") throw runtimeError("REQUEST_TIMEOUT", "检测模型超时，请重试。", true);
    throw runtimeError("PROVIDER_ERROR", "无法连接到 API 地址。请检查地址和网络。", true);
  } finally {
    clearTimeout(timeout);
  }
}

function catalogError(status) {
  if ([401, 403].includes(status)) return runtimeError("PROVIDER_AUTH_FAILED", "API Key 无效或缺少模型目录权限。请核对密钥后重试。");
  if ([404, 405, 501].includes(status)) return runtimeError("PROVIDER_ERROR", "服务商未提供模型列表接口。可保存服务商后手动添加模型。");
  return runtimeError("PROVIDER_ERROR", `无法读取模型目录（HTTP ${status}）。可以重试或手动添加模型。`, true);
}
