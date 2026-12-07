const { readFile } = require("node:fs/promises");
const { once } = require("node:events");
const { join } = require("node:path");

const HOST_SCOPE = "ignis";
const MAX_INPUT_BYTES = 32 * 1024;
const MAX_IMAGE_BYTES = 14 * 1024 * 1024;
const DEFAULT_OUTPUT_TOKENS = 2048;
const MAX_OUTPUT_TOKENS = 4096;
const CLIENT_ERRORS = new Map([
  ["MODEL_NOT_FOUND", 404], ["MODEL_SLOT_NOT_CONFIGURED", 400],
  ["MODEL_DISABLED", 403], ["PROVIDER_DISABLED", 403],
  ["RATE_LIMITED", 429], ["REQUEST_TIMEOUT", 504], ["UNSUPPORTED_RESPONSE_FORMAT", 400],
  ["INVALID_INPUT", 400], ["UNSUPPORTED_FEATURE", 400]
]);

module.exports = {
  id: "modora",
  name: "Modora",
  description: "Serve the Modora model catalog, chat and multimodal generation",
  obsidianPlugin: join(__dirname, "obsidian"),
  async register({ router, dataDir }) {
    const [{ createRuntime }, { normalizeConfig }, protocols, settings, secrets] = await Promise.all([
      import("../../core/runtime.js"),
      import("../../core/config.js"),
      import("../../core/protocols.js"),
      loadJson(join(dataDir, "config.json"), "config.json"),
      loadJson(join(dataDir, "secrets.json"), "secrets.json")
    ]);
    const { runtimeConfig, credentials, endpoints } = prepareSettings(settings, secrets, normalizeConfig, protocols);
    const runtime = createRuntime({
      readConfig: () => runtimeConfig,
      readCredentials: () => credentials,
      isAuthorized: () => true,
      ensureEndpointAccess: (endpoint) => {
        if (!endpoints.has(endpoint)) throw new Error("Endpoint is not configured");
      },
      fetch: (...args) => globalThis.fetch(...args)
    });

    function route(type) {
      const streaming = type.endsWith("Stream");
      const task = streaming ? type.slice(0, -"Stream".length) : type;
      const validateOptions = { image: imageOptions, chat: chatOptions, generate: generateOptions }[task];
      return async (req, res) => {
        res.set("Cache-Control", "no-store");
        if (!isSameOriginRequest(req)) return fail(res, 403, "CROSS_ORIGIN_REQUEST");
        let options;
        if (validateOptions) {
          if (!req.is("application/json")) return fail(res, 415, "JSON_REQUIRED");
          options = validateOptions(req.body);
          if (!options) return fail(res, 400, `INVALID_${task.toUpperCase()}_OPTIONS`);
        }
        if (streaming) return streamResponse(runtime, type, options, res);
        try {
          const result = await runtime.handleRequest({ type, options }, HOST_SCOPE);
          return res.json(result);
        } catch (error) {
          const status = CLIENT_ERRORS.get(error?.code);
          return status ? fail(res, status, error.code) : fail(res, 502, "UPSTREAM_ERROR");
        }
      };
    }

    router.get("/models", route("list"));
    router.post("/chat", route("chat"));
    router.post("/chat/stream", route("chatStream"));
    router.post("/image", route("image"));
    router.post("/image/stream", route("imageStream"));
    router.post("/generate", route("generate"));
    router.post("/generate/stream", route("generateStream"));
  }
};

function isSameOriginRequest(req) {
  const site = req.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.get("Origin");
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol) && url.origin === origin &&
      url.host === req.get("Host")?.toLowerCase();
  } catch {
    return false;
  }
}

async function streamResponse(runtime, type, options, res) {
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once("close", close);
  try {
    await runtime.handleRequest({ type, options }, HOST_SCOPE, {
      signal: controller.signal,
      async onChunk(chunk) {
        controller.signal.throwIfAborted();
        if (!res.headersSent) {
          res.set("Content-Type", "text/event-stream; charset=utf-8");
          res.set("Cache-Control", "no-store, no-transform");
          res.flushHeaders();
        }
        if (!res.write(`data: ${JSON.stringify(chunk)}\n\n`)) {
          await once(res, "drain", { signal: controller.signal });
        }
      }
    });
    if (!res.destroyed) res.end();
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    const status = CLIENT_ERRORS.get(error?.code);
    const code = status ? error.code : "UPSTREAM_ERROR";
    if (!res.headersSent) return fail(res, status || 502, code);
    res.end(`data: ${JSON.stringify({ type: "error", error: { code } })}\n\n`);
  } finally {
    res.off("close", close);
  }
}

async function loadJson(path, name) {
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`Modora requires a readable, valid ${name} in its Ignis data directory`);
  }
}

function prepareSettings(settings, secrets, normalizeConfig, { PROVIDER_PROTOCOLS, MODEL_PROTOCOLS }) {
  if (!record(settings) || settings.schemaVersion !== 2 || !Array.isArray(settings.providers)) {
    throw new Error("Invalid Modora Ignis config format; expected schemaVersion 2");
  }
  if (!Array.isArray(secrets)) throw new Error("Modora secrets.json must contain an array of { id, sk }");
  const secretKeys = new Map();
  for (const secret of secrets) {
    if (!record(secret) || Object.keys(secret).length !== 2 || !validId(secret.id) ||
        typeof secret.sk !== "string" || !/^[\x21-\x7e]+$/.test(secret.sk) || secretKeys.has(secret.id)) {
      throw new Error("Modora secrets.json has an invalid or duplicate secret entry");
    }
    secretKeys.set(secret.id, secret.sk);
  }

  const providerSecretIds = new Map();
  const providerFields = new Set(["id", "name", "url", "vendor", "apiType", "secretId", "enabled", "models"]);
  const modelFields = new Set(["id", "name", "enabled", "toolCalling", "vision", "apiType", "imageOutput", "maxInputTokens", "maxOutputTokens"]);
  if (Object.keys(settings).some((field) => !["schemaVersion", "providers", "slots", "taskDefaults"].includes(field))) {
    throw new Error("Modora config.json has an unsupported top-level field");
  }
  for (const provider of settings.providers) {
    if (!record(provider) || !validId(provider.id) || providerSecretIds.has(provider.id) || !validId(provider.secretId) ||
        Object.keys(provider).some((field) => !providerFields.has(field)) || !Array.isArray(provider.models)) {
      throw new Error("Modora config.json has an invalid or duplicate provider; use secretId, not an inline key");
    }
    if (provider.models.some((model) => !record(model) || !validId(model.id) ||
        (model.apiType !== undefined && !MODEL_PROTOCOLS.includes(model.apiType)) ||
        Object.keys(model).some((field) => !modelFields.has(field)))) {
      throw new Error("Modora config.json has an invalid model; per-model URL overrides are not supported");
    }
    providerSecretIds.set(provider.id, provider.secretId);
  }

  const runtimeConfig = normalizeConfig(settings);
  const credentials = Object.create(null);
  const endpoints = new Set();
  for (const provider of runtimeConfig.providers) {
    if (!provider.enabled) continue;
    const url = parseEndpoint(provider.url);
    if (!url || !PROVIDER_PROTOCOLS.includes(provider.apiType)) {
      throw new Error("Modora Ignis requires an HTTPS provider URL and a supported protocol");
    }
    if (new Set(provider.models.map((model) => model.id)).size !== provider.models.length) {
      throw new Error("Duplicate Modora model ID in a provider");
    }
    const key = secretKeys.get(providerSecretIds.get(provider.id));
    if (!key) throw new Error("An enabled Modora provider references a missing secret ID");
    credentials[provider.id] = key;
    provider.url = url.href;
    endpoints.add(provider.url);
  }
  if (!runtimeConfig.providers.some((provider) => provider.enabled && provider.models.some((model) => model.enabled))) {
    throw new Error("Modora Ignis requires at least one enabled model");
  }
  runtimeConfig.limits = normalizeConfig().limits;
  runtimeConfig.limits.sitePerMinute = runtimeConfig.limits.globalPerMinute;
  runtimeConfig.limits.maxOutputTokens = MAX_OUTPUT_TOKENS;
  return { runtimeConfig, credentials, endpoints };
}

function validId(value) {
  return typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 256;
}

function parseEndpoint(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash) return url;
  } catch {}
  return null;
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validSelector(model) {
  return model === undefined || (typeof model === "string" && model.length > 0 && model.length <= 256) ||
    (record(model) && Object.keys(model).length === 2 && [model.providerId, model.modelId].every((id) =>
      typeof id === "string" && id.length > 0 && id.length <= 256));
}

function imageOptions(body) {
  if (!record(body) || Object.keys(body).some((key) => !["model", "prompt", "size", "image"].includes(key))) return null;
  if (!validSelector(body.model) || typeof body.prompt !== "string" || Buffer.byteLength(body.prompt) > MAX_INPUT_BYTES ||
      (body.image !== undefined && (!record(body.image) || typeof body.image.data !== "string" || body.image.data.length > MAX_IMAGE_BYTES))) return null;
  return body;
}

function generateOptions(body) {
  if (!record(body) || Object.keys(body).some((key) => !["model", "input", "outputModalities", "maxOutputTokens"].includes(key))) return null;
  const { model, input, outputModalities, maxOutputTokens = DEFAULT_OUTPUT_TOKENS } = body;
  if (!validSelector(model) || (maxOutputTokens !== undefined &&
      (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > MAX_OUTPUT_TOKENS))) return null;
  const validated = chatOptions({ messages: [{ role: "user", content: input }] });
  if (!validated) return null;
  return { model, input: validated.messages[0].content, outputModalities, maxOutputTokens };
}

function chatOptions(body) {
  if (!record(body) || Object.keys(body).some((key) => !["model", "messages", "maxOutputTokens", "responseFormat"].includes(key))) return null;
  const { model, messages, maxOutputTokens = DEFAULT_OUTPUT_TOKENS, responseFormat } = body;
  if (responseFormat !== undefined &&
      (!record(responseFormat) || Object.keys(responseFormat).length !== 1 || responseFormat.type !== "json_object")) return null;
  const outputLimit = responseFormat ? MAX_OUTPUT_TOKENS : DEFAULT_OUTPUT_TOKENS;
  if (!validSelector(model) || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > outputLimit ||
      !Array.isArray(messages) || !messages.length || messages.length > 64) return null;
  let bytes = 0;
  let mediaBytes = 0;
  const cleanMessages = [];
  for (const message of messages) {
    if (!record(message) || !["system", "user", "assistant"].includes(message.role)) return null;
    if (typeof message.content === "string") {
      bytes += Buffer.byteLength(message.content, "utf8");
    } else if (message.role === "user" && Array.isArray(message.content) && message.content.length <= 64) {
      for (const part of message.content) {
        if (part?.type === "text" && typeof part.text === "string") bytes += Buffer.byteLength(part.text, "utf8");
        else if (part?.type === "image" && typeof part.data === "string") mediaBytes += part.data.length;
        else return null;
      }
    } else return null;
    if (bytes > MAX_INPUT_BYTES || mediaBytes > MAX_IMAGE_BYTES) return null;
    cleanMessages.push({ role: message.role, content: message.content });
  }
  return { model, messages: cleanMessages, maxOutputTokens, ...(responseFormat && { responseFormat: { type: "json_object" } }) };
}

function fail(res, status, code) {
  return res.status(status).json({ error: { code } });
}
