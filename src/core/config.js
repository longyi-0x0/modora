import { IMAGES, MODEL_PROTOCOLS, TASK_DEFAULTS } from "./protocols.js";

const DEFAULT_CONFIG = {
  schemaVersion: 1,
  providers: [],
  slots: { default: null, low: null, medium: null, high: null, xhigh: null },
  taskDefaults: Object.fromEntries(TASK_DEFAULTS.map((task) => [task, null])),
  authorizedOrigins: [],
  limits: { globalPerMinute: 30, sitePerMinute: 10, requestTimeoutMs: 120000, maxOutputTokens: 8192 }
};

export function normalizeConfig(input = {}) {
  const config = structuredClone(DEFAULT_CONFIG);
  if (Array.isArray(input.providers)) config.providers = input.providers.map(normalizeProvider).filter(Boolean);
  if (input.slots && typeof input.slots === "object") {
    for (const slot of Object.keys(config.slots)) config.slots[slot] = normalizeTarget(input.slots[slot]);
  }
  for (const task of TASK_DEFAULTS) config.taskDefaults[task] = normalizeTarget(input.taskDefaults?.[task]);
  if (Array.isArray(input.authorizedOrigins)) config.authorizedOrigins = [...new Set(input.authorizedOrigins.filter((x) => typeof x === "string"))];
  if (input.limits && typeof input.limits === "object") config.limits = { ...config.limits, ...input.limits };
  return config;
}

function normalizeProvider(provider) {
  if (!provider || typeof provider.id !== "string" || !provider.id.trim()) return null;
  return {
    id: provider.id.trim(), name: String(provider.name || provider.id), vendor: String(provider.vendor || "customendpoint"),
    apiType: String(provider.apiType || "chat-completions"), enabled: provider.enabled !== false,
    url: String(provider.url || ""), autoRefresh: provider.autoRefresh === true,
    connectionRevision: Number.isInteger(provider.connectionRevision) ? provider.connectionRevision : 0,
    refreshedAt: Number.isFinite(provider.refreshedAt) ? provider.refreshedAt : null,
    refreshError: typeof provider.refreshError === "string" ? provider.refreshError : "",
    models: Array.isArray(provider.models) ? provider.models.map(normalizeModel).filter(Boolean) : []
  };
}

function normalizeModel(model) {
  if (!model || typeof model.id !== "string" || !model.id.trim()) return null;
  return {
    id: model.id.trim(), name: String(model.name || model.id), url: String(model.url || ""), enabled: model.enabled !== false,
    toolCalling: model.apiType !== IMAGES && Boolean(model.toolCalling), vision: model.apiType === IMAGES || Boolean(model.vision),
    ...(MODEL_PROTOCOLS.includes(model.apiType) ? { apiType: model.apiType } : {}),
    ...(model.imageOutput === true ? { imageOutput: true } : {}),
    ...(Number.isFinite(model.maxInputTokens) ? { maxInputTokens: model.maxInputTokens } : {}),
    ...(Number.isFinite(model.maxOutputTokens) ? { maxOutputTokens: model.maxOutputTokens } : {})
  };
}

function normalizeTarget(target) {
  return target && typeof target.providerId === "string" && typeof target.modelId === "string"
    ? { providerId: target.providerId, modelId: target.modelId } : null;
}
