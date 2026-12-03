const MODEL_SLOTS = ["default", "low", "medium", "high", "xhigh"];

function resolveModel(config, selector) {
  const selected = selector === undefined ? "default" : selector;
  const target = typeof selected === "string" ? config.slots[selected] : selected;
  if (typeof selected === "string" && !MODEL_SLOTS.includes(selected)) throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", `未知模型入口: ${selected}`, false);
  if (!target) throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", `模型入口未配置: ${selected}`, false);
  const provider = config.providers.find((item) => item.id === target.providerId);
  if (!provider) throw runtimeError("MODEL_NOT_FOUND", `Provider 不存在: ${target.providerId}`, false);
  if (!provider.enabled) throw runtimeError("PROVIDER_DISABLED", `Provider 已禁用: ${provider.name}`, false);
  const model = provider.models.find((item) => item.id === target.modelId);
  if (!model) throw runtimeError("MODEL_NOT_FOUND", `模型不存在: ${target.providerId}/${target.modelId}`, false);
  if (!model.enabled) throw runtimeError("MODEL_DISABLED", `模型已禁用: ${model.name}`, false);
  if (!model.url) throw runtimeError("PROVIDER_NOT_CONFIGURED", `模型未配置 Endpoint: ${model.name}`, false);
  return { provider, model };
}

function publicProviders(config) {
  return config.providers.filter((provider) => provider.enabled).map((provider) => ({
    id: provider.id, name: provider.name, vendor: provider.vendor, apiType: provider.apiType,
    models: provider.models.filter((model) => model.enabled).map((model) => ({ id: model.id, name: model.name, toolCalling: model.toolCalling, vision: model.vision, ...(Number.isFinite(model.maxInputTokens) ? { maxInputTokens: model.maxInputTokens } : {}), ...(Number.isFinite(model.maxOutputTokens) ? { maxOutputTokens: model.maxOutputTokens } : {}) }))
  }));
}

function runtimeError(code, message, retryable = false) {
  const error = new Error(message); error.name = "LLMError"; error.code = code; error.retryable = retryable; return error;
}

globalThis.ModoraRuntime = { MODEL_SLOTS, resolveModel, publicProviders, runtimeError };
