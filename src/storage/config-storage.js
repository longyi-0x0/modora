const DEFAULT_CONFIG = {
  schemaVersion: 1,
  providers: [],
  slots: { default: null, low: null, medium: null, high: null, xhigh: null },
  authorizedOrigins: [],
  limits: { globalPerMinute: 30, sitePerMinute: 10, requestTimeoutMs: 120000, maxOutputTokens: 8192 }
};

async function readConfig() {
  const stored = await chrome.storage.local.get(["modora.config"]);
  return normalizeConfig(stored["modora.config"] || {});
}

async function writeConfig(config) {
  const normalized = normalizeConfig(config);
  await chrome.storage.local.set({ "modora.config": normalized });
  return normalized;
}

async function readCredentials() {
  const stored = await chrome.storage.local.get(["modora.credentials"]);
  return stored["modora.credentials"] || {};
}

async function writeCredentials(credentials) {
  await chrome.storage.local.set({ "modora.credentials": credentials });
  return credentials;
}

function normalizeConfig(input) {
  const config = structuredClone(DEFAULT_CONFIG);
  if (Array.isArray(input.providers)) config.providers = input.providers.map(normalizeProvider).filter(Boolean);
  if (input.slots && typeof input.slots === "object") {
    for (const slot of Object.keys(config.slots)) config.slots[slot] = normalizeTarget(input.slots[slot]);
  }
  if (Array.isArray(input.authorizedOrigins)) config.authorizedOrigins = [...new Set(input.authorizedOrigins.filter((x) => typeof x === "string"))];
  if (input.limits && typeof input.limits === "object") config.limits = { ...config.limits, ...input.limits };
  return config;
}

function normalizeProvider(provider) {
  if (!provider || typeof provider.id !== "string" || !provider.id.trim()) return null;
  return {
    id: provider.id.trim(), name: String(provider.name || provider.id), vendor: String(provider.vendor || "customendpoint"),
    apiType: String(provider.apiType || "chat-completions"), enabled: provider.enabled !== false,
    models: Array.isArray(provider.models) ? provider.models.map(normalizeModel).filter(Boolean) : []
  };
}

function normalizeModel(model) {
  if (!model || typeof model.id !== "string" || !model.id.trim()) return null;
  return {
    id: model.id.trim(), name: String(model.name || model.id), url: String(model.url || ""), enabled: model.enabled !== false,
    toolCalling: Boolean(model.toolCalling), vision: Boolean(model.vision),
    ...(Number.isFinite(model.maxInputTokens) ? { maxInputTokens: model.maxInputTokens } : {}),
    ...(Number.isFinite(model.maxOutputTokens) ? { maxOutputTokens: model.maxOutputTokens } : {})
  };
}

function normalizeTarget(target) {
  return target && typeof target.providerId === "string" && typeof target.modelId === "string"
    ? { providerId: target.providerId, modelId: target.modelId } : null;
}

globalThis.ModoraStorage = { DEFAULT_CONFIG, readConfig, writeConfig, readCredentials, writeCredentials, normalizeConfig };
