import { availableModels, modelCapabilities, MODEL_SLOTS, runtimeError, sameTarget } from "../../core/model-resolver.js";
import { endpointUrl, fetchModelCatalog, providerVendor } from "../../core/provider-connection.js";
import { IMAGES, MODEL_PROTOCOLS, OPENAI, PROVIDER_PROTOCOLS, TASK_DEFAULTS } from "../../core/protocols.js";
import { requestModel } from "../../core/runtime.js";
import { extensionApi } from "./api.js";
import { ensureEndpointAccess } from "./permissions.js";
import { readSettings, updateSettings } from "./storage.js";

const network = { ensureEndpointAccess, fetch: (url, options) => fetch(url, options) };
const alarmPrefix = "modora.catalog:";
const refreshing = new Map();
let syncingAlarms = Promise.resolve();

export function settingsMessage({ action, ...data }) {
  switch (action) {
    case "get": return getSettings();
    case "detect": return detectModels(data);
    case "provider-save": return saveProvider(data);
    case "provider-delete": return deleteProvider(data.providerId);
    case "provider-refresh": return refreshProvider(data.providerId);
    case "model-import": return importModels(data);
    case "model-save": return saveModel(data);
    case "model-test": return testModel(data);
    case "model-delete": return deleteModels(data);
    case "assignment": return setAssignment(data);
    default: throw runtimeError("RUNTIME_UNAVAILABLE", "无法识别该设置操作。");
  }
}

async function getSettings() {
  const { config, credentials } = await readSettings();
  return {
    config,
    configuredKeys: config.providers.filter((provider) => storedKey(credentials, provider)).map(({ id }) => id)
  };
}

function providerFor(config, id) {
  const provider = config.providers.find((item) => item.id === id);
  if (!provider) throw runtimeError("MODEL_NOT_FOUND", "此服务商已删除。");
  return provider;
}

function manualProvider(config, id) {
  const provider = providerFor(config, id);
  if (provider.autoRefresh) throw runtimeError("PROVIDER_ERROR", "该服务商通过自动更新管理模型。");
  return provider;
}

function storedKey(credentials, provider) {
  return provider && Object.hasOwn(credentials, provider.id) ? credentials[provider.id] : "";
}

function checkRevision(provider, revision) {
  if (provider && provider.connectionRevision !== revision) {
    throw runtimeError("PROVIDER_ERROR", "服务商连接已更新，请重新打开弹窗。");
  }
}

function connectionDetails(data, provider, credentials) {
  checkRevision(provider, data.revision);
  const url = endpointUrl(data.url);
  const apiType = PROVIDER_PROTOCOLS.includes(data.apiType) ? data.apiType : OPENAI;
  const key = String(data.key || "").trim();
  const previousEndpoints = provider?.url ? [provider.url] : provider?.models.map((model) => model.url).filter(Boolean) || [];
  if (!key && previousEndpoints.length && !previousEndpoints.every((endpoint) => originOf(endpoint) === url.origin)) {
    throw runtimeError("PROVIDER_AUTH_FAILED", "接口来源已变更。请输入用于新地址的 API Key。");
  }
  const apiKey = key || storedKey(credentials, provider);
  if (!apiKey) throw runtimeError("PROVIDER_AUTH_FAILED", "请输入 API Key。");
  return { url: url.href, apiType, key, apiKey };
}

function originOf(endpoint) {
  try { return endpointUrl(endpoint).origin; } catch { return ""; }
}

async function detectModels(data) {
  const { config, credentials } = await readSettings();
  if (data.connection) {
    const provider = data.providerId ? providerFor(config, data.providerId) : null;
    const connection = connectionDetails(data.connection, provider, credentials);
    return fetchModelCatalog({
      endpoint: connection.url, apiType: connection.apiType, apiKey: connection.apiKey, ...network
    });
  }
  const provider = manualProvider(config, data.providerId);
  checkRevision(provider, data.revision);
  return fetchModelCatalog({
    endpoint: provider.url, apiType: provider.apiType, apiKey: storedKey(credentials, provider), ...network
  });
}

async function saveProvider(data) {
  const name = String(data.name || "").trim();
  if (!name) throw runtimeError("PROVIDER_ERROR", "请输入服务商名称。");
  await ensureEndpointAccess(data.url);
  const result = await updateSettings((config, credentials) => {
    const existing = data.providerId ? providerFor(config, data.providerId) : null;
    const { url, apiType, key } = connectionDetails(data, existing, credentials);
    const autoRefresh = data.autoRefresh === true;
    const connectionChanged = !existing || url !== existing.url || apiType !== existing.apiType || Boolean(key);
    if (autoRefresh && connectionChanged && !data.catalogLoaded) {
      throw runtimeError("PROVIDER_ERROR", "请先检测模型，再开启自动更新。");
    }
    const provider = existing ?? { id: crypto.randomUUID(), enabled: true, models: [], connectionRevision: 0 };
    const changed = connectionChanged || autoRefresh !== Boolean(provider.autoRefresh);
    if (changed) provider.connectionRevision += 1;
    Object.assign(provider, { name, url, apiType, autoRefresh, vendor: connectionChanged ? providerVendor(url) : provider.vendor });
    if (connectionChanged) provider.refreshedAt = null;
    if (data.catalogLoaded) provider.refreshedAt = Date.now();
    if (connectionChanged || data.catalogLoaded || !autoRefresh) provider.refreshError = "";
    if (key) Object.defineProperty(credentials, provider.id, { value: key, writable: true, enumerable: true, configurable: true });
    if (!existing) config.providers.push(provider);
    return { providerId: provider.id, count: appendModels(provider, data.models) };
  });
  await syncRefreshAlarms();
  return result;
}

function appendModels(provider, catalog) {
  const existing = new Set(provider.models.map(({ id }) => id));
  const before = existing.size;
  for (const entry of catalog || []) {
    if (existing.has(entry.id)) continue;
    existing.add(entry.id);
    provider.models.push({ ...entry, enabled: true, url: "" });
  }
  return existing.size - before;
}

async function deleteProvider(id) {
  await updateSettings((config, credentials) => {
    providerFor(config, id);
    config.providers = config.providers.filter((provider) => provider.id !== id);
    delete credentials[id];
  });
  await syncRefreshAlarms();
}

function importModels(data) {
  return updateSettings((config) => {
    const provider = manualProvider(config, data.providerId);
    checkRevision(provider, data.revision);
    return appendModels(provider, data.models);
  });
}

function saveModel(data) {
  const url = data.url ? endpointUrl(data.url).href : "";
  return updateSettings((config) => {
    const provider = data.editing ? providerFor(config, data.providerId) : manualProvider(config, data.providerId);
    checkRevision(provider, data.revision);
    if (!url && !provider.url) throw runtimeError("PROVIDER_NOT_CONFIGURED", "请先编辑服务商填写 API 基础地址，或为模型填写接口地址。");
    const id = String(data.modelId || "").trim();
    if (!id) throw runtimeError("PROVIDER_ERROR", "请输入模型 ID。");
    const existing = provider.models.find((model) => model.id === id);
    if (data.editing && !existing) throw runtimeError("MODEL_NOT_FOUND", "此模型已删除。");
    if (!data.editing && existing) throw runtimeError("PROVIDER_ERROR", "这个服务商中已有相同的模型 ID。");
    const model = existing ?? { id, enabled: true };
    Object.assign(model, { name: data.name || id, url, toolCalling: data.toolCalling, vision: data.vision });
    updateModelProtocol(model, data);
    if (!existing) provider.models.push(model);
  });
}

function updateModelProtocol(model, data) {
  if (MODEL_PROTOCOLS.includes(data.apiType)) model.apiType = data.apiType;
  else delete model.apiType;
  if (data.imageOutput === true) model.imageOutput = true;
  else delete model.imageOutput;
  if (model.apiType === IMAGES) Object.assign(model, { toolCalling: false, vision: true });
}

async function testModel(data) {
  const { config, credentials } = await readSettings();
  const provider = providerFor(config, data.providerId);
  checkRevision(provider, data.revision);
  const existing = provider.models.find((model) => model.id === data.modelId);
  if (!existing) throw runtimeError("MODEL_NOT_FOUND", "此模型已删除。");
  const model = { ...existing, url: data.url };
  updateModelProtocol(model, data);
  const { tasks } = modelCapabilities(model, model.apiType || provider.apiType);
  const message = tasks.includes("image") ? { type: "image", options: { prompt: "Draw a simple blue circle." } }
    : tasks.includes("chat") ? { type: "chat", options: { messages: [{ role: "user", content: "Reply with OK." }], maxOutputTokens: 24 } }
    : { type: "generate", options: { input: "Reply with OK." } };
  await requestModel(message, {
    provider, model, endpoint: model.url || provider.url
  }, credentials, {
    ...config.limits, ...(message.type === "chat" && { requestTimeoutMs: 20000 })
  }, network);
}

function deleteModels(data) {
  return updateSettings((config) => {
    const provider = manualProvider(config, data.providerId);
    const selected = new Set(data.modelIds);
    const before = provider.models.length;
    provider.models = provider.models.filter((model) => !selected.has(model.id));
    return before - provider.models.length;
  });
}

function setAssignment(data) {
  return updateSettings((config) => {
    const task = TASK_DEFAULTS.includes(data.slot) ? data.slot : "chat";
    if (task === "chat" && !MODEL_SLOTS.includes(data.slot)) throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", "无法识别此档位。");
    if (data.target && !availableModels(config).some(({ provider, model, target }) =>
      sameTarget(target, data.target) && modelCapabilities(model, model.apiType || provider.apiType).tasks.includes(task))) {
      throw runtimeError("MODEL_NOT_FOUND", "此模型已不可用。");
    }
    if (task !== "chat") config.taskDefaults[task] = data.target;
    else config.slots[data.slot] = data.target;
  });
}

export function syncRefreshAlarms() {
  syncingAlarms = syncingAlarms.catch(() => {}).then(async () => {
    const { config } = await readSettings();
    const desired = new Set(config.providers.filter((provider) => provider.autoRefresh).map(({ id }) => alarmPrefix + id));
    for (const { name } of await extensionApi.alarms.getAll()) {
      if (name.startsWith(alarmPrefix) && !desired.delete(name)) await extensionApi.alarms.clear(name);
    }
    for (const name of desired) await extensionApi.alarms.create(name, { periodInMinutes: 60 });
  });
  return syncingAlarms;
}

export function onRefreshAlarm({ name }) {
  if (name.startsWith(alarmPrefix)) refreshProvider(name.slice(alarmPrefix.length)).catch(() => {});
}

async function refreshProvider(id) {
  const { config, credentials } = await readSettings();
  const provider = providerFor(config, id);
  if (!provider.autoRefresh) return 0;
  const current = refreshing.get(id);
  if (current?.revision === provider.connectionRevision) return current.result;
  const result = performRefresh(provider, storedKey(credentials, provider)).finally(() => {
    if (refreshing.get(id)?.result === result) refreshing.delete(id);
  });
  refreshing.set(id, { revision: provider.connectionRevision, result });
  return result;
}

async function performRefresh(provider, apiKey) {
  let catalog;
  let failure;
  try {
    catalog = await fetchModelCatalog({
      endpoint: provider.url, apiType: provider.apiType, apiKey, ...network
    });
  } catch (error) { failure = error; }
  const count = await updateSettings((latest) => {
    const current = latest.providers.find((item) => item.id === provider.id);
    if (!current?.autoRefresh || current.connectionRevision !== provider.connectionRevision) return 0;
    current.refreshError = failure?.message || "";
    if (failure) return 0;
    current.refreshedAt = Date.now();
    return appendModels(current, catalog);
  });
  if (failure) throw failure;
  return count;
}
