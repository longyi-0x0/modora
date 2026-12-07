import { GEMINI, IMAGES, RESPONSES, TASK_DEFAULTS } from "./protocols.js";

export const MODEL_SLOTS = ["default", "low", "medium", "high", "xhigh"];
const FALLBACKS = {
  default: ["default"],
  low: ["low", "medium", "high", "xhigh", "default"],
  medium: ["medium", "low", "high", "xhigh", "default"],
  high: ["high", "medium", "xhigh", "low", "default"],
  xhigh: ["xhigh", "high", "medium", "low", "default"]
};

export function modelCapabilities(model, apiType = model.apiType) {
  if (apiType === IMAGES) {
    return { tasks: ["image", "generate"], input: ["text", "image"], output: ["image"], streaming: false };
  }
  const input = model.vision ? ["text", "image"] : ["text"];
  if (apiType === GEMINI || apiType === RESPONSES) {
    return {
      tasks: model.imageOutput ? ["generate", "image"] : ["generate"], input,
      output: model.imageOutput ? ["text", "image"] : ["text"], streaming: true,
      ...(apiType === GEMINI && model.imageOutput && { outputCombinations: [["image"], ["text", "image"]] })
    };
  }
  return { tasks: ["chat", "generate"], input, output: ["text"], streaming: true };
}

export function resolveModel(config, selector, { task = "chat", input, output = [], streaming = false } = {}) {
  const supports = ({ provider, model }) => {
    const capability = modelCapabilities(model, model.apiType || provider.apiType);
    return capability.tasks.includes(task) && (!input || capability.input.includes(input)) &&
      output.every((modality) => capability.output.includes(modality)) && (!streaming || capability.streaming) &&
      (!output.length || !capability.outputCombinations ||
        capability.outputCombinations.some((combination) => combination.length === output.length &&
          output.every((modality) => combination.includes(modality))));
  };
  const selected = selector === undefined || selector === "auto" ? "default" : selector;
  if (typeof selected !== "string") {
    const entry = resolveTarget(config, selected);
    if (!supports(entry)) throw runtimeError("UNSUPPORTED_FEATURE", "所选模型不支持此任务、模态组合或流式输出。");
    return entry;
  }
  if (!Object.hasOwn(FALLBACKS, selected)) throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", `未知模型入口: ${selected}`);
  const available = availableModels(config).filter(supports);
  if (task !== "chat") {
    if (selected !== "default") throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", "推理档位适用于对话任务。");
    const assigned = available.find(({ target }) => sameTarget(config.taskDefaults?.[task], target));
    const dedicatedImage = task === "generate" && output.length === 1 && output[0] === "image"
      ? available.find(({ target }) => sameTarget(config.taskDefaults?.image, target)) : null;
    const preferredChat = task === "generate" && output.length === 1 && output[0] === "text"
      ? available.find(({ target }) => sameTarget(config.slots.default, target)) : null;
    if (assigned || dedicatedImage || preferredChat || available.length) return assigned || dedicatedImage || preferredChat || available[0];
    throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", "没有支持此任务的模型。");
  }
  for (const slot of FALLBACKS[selected]) {
    const model = available.find((item) => sameTarget(config.slots[slot], item.target));
    if (model) return model;
  }
  if (available.length) return available[0];
  throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", `没有可用模型: ${selected}`);
}

function resolveTarget(config, target) {
  if (!target) throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", "模型入口未配置");
  const provider = config.providers.find((item) => item.id === target.providerId);
  if (!provider) throw runtimeError("MODEL_NOT_FOUND", `Provider 不存在: ${target.providerId}`, false);
  if (!provider.enabled) throw runtimeError("PROVIDER_DISABLED", `Provider 已禁用: ${provider.name}`, false);
  const model = provider.models.find((item) => item.id === target.modelId);
  if (!model) throw runtimeError("MODEL_NOT_FOUND", `模型不存在: ${target.providerId}/${target.modelId}`, false);
  if (!model.enabled) throw runtimeError("MODEL_DISABLED", `模型已禁用: ${model.name}`, false);
  const endpoint = model.url || provider.url;
  if (!endpoint) throw runtimeError("PROVIDER_NOT_CONFIGURED", `模型未配置 Endpoint: ${model.name}`, false);
  return { provider, model, endpoint };
}

export function availableModels(config) {
  return config.providers.filter((provider) => provider.enabled).flatMap((provider) =>
    provider.models.filter((model) => model.enabled && (model.url || provider.url)).map((model) => ({
      provider, model, endpoint: model.url || provider.url,
      target: { providerId: provider.id, modelId: model.id }
    }))
  );
}

export function sameTarget(first, second) {
  return first && second && first.providerId === second.providerId && first.modelId === second.modelId;
}

export function repairAssignments(config) {
  const available = availableModels(config);
  const chatModels = available.filter(({ provider, model }) => modelCapabilities(model, model.apiType || provider.apiType).tasks.includes("chat"));
  for (const slot of MODEL_SLOTS.slice(1)) {
    const target = config.slots[slot];
    if (!target) continue;
    const provider = config.providers.find(({ id }) => id === target.providerId);
    if (!provider?.models.some((model) => model.id === target.modelId &&
      modelCapabilities(model, model.apiType || provider.apiType).tasks.includes("chat"))) config.slots[slot] = null;
  }
  if (!chatModels.some(({ target }) => sameTarget(config.slots.default, target))) {
    config.slots.default = chatModels[0]?.target ?? null;
  }
  for (const task of TASK_DEFAULTS) {
    if (config.taskDefaults?.[task] && !available.some(({ provider, model, target }) =>
      modelCapabilities(model, model.apiType || provider.apiType).tasks.includes(task) &&
      sameTarget(config.taskDefaults[task], target))) {
      config.taskDefaults[task] = null;
    }
  }
}

export function publicProviders(config) {
  return config.providers.filter((provider) => provider.enabled).map((provider) => ({
    id: provider.id, name: provider.name, vendor: provider.vendor, apiType: provider.apiType,
    models: provider.models.filter((model) => model.enabled).map((model) => ({
      id: model.id, name: model.name, toolCalling: model.toolCalling, vision: model.vision,
      capabilities: modelCapabilities(model, model.apiType || provider.apiType),
      ...(Number.isFinite(model.maxInputTokens) ? { maxInputTokens: model.maxInputTokens } : {}),
      ...(Number.isFinite(model.maxOutputTokens) ? { maxOutputTokens: model.maxOutputTokens } : {})
    }))
  }));
}

export function runtimeError(code, message, retryable = false) {
  const error = new Error(message); error.name = "LLMError"; error.code = code; error.retryable = retryable; return error;
}
