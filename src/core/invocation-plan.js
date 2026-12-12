const modalities = ["text", "image"];
const operations = ["chat", "generate", "image"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
const positive = value => Number.isSafeInteger(value) && value > 0;
const combination = (allowed, values) => allowed.some(group =>
  group.length === values.length && values.every(value => group.includes(value)));
const unsupported = () => Object.assign(new Error("Model does not support the requested capabilities"), { code: "UNSUPPORTED_FEATURE" });

function supportsReasoning(caps, options) {
  return record(options) && Object.keys(options).every(key => ["effort", "budgetTokens", "summary"].includes(key)) &&
    (options.effort === undefined || caps.efforts?.includes(options.effort)) &&
    (options.budgetTokens === undefined || (positive(options.budgetTokens) && caps.budgetTokens &&
      options.budgetTokens >= caps.budgetTokens.min && options.budgetTokens <= caps.budgetTokens.max)) &&
    (options.summary === undefined || options.summary === false || (options.summary === true && caps.summary === true)) &&
    (options.effort === undefined || options.budgetTokens === undefined);
}

function targetMatches({ provider, model }, target) {
  return provider.id === target?.providerId && model.id === target?.modelId;
}

function requestNeeds(task, options, helpers) {
  if (task === "chat") {
    const hasImage = helpers.validateChatParts(options.messages);
    const hasText = options.messages.some(message => typeof message.content === "string" ||
      message.content?.some(part => part.type === "text"));
    return { input: modalities.filter(type => type === "text" ? hasText : hasImage), output: ["text"] };
  }
  if (task === "image") {
    return { input: helpers.imageOptions(options).image ? modalities : ["text"], output: ["image"] };
  }
  const generation = helpers.generationOptions(options);
  return { input: [...new Set(generation.input.map(part => part.type))], output: generation.outputModalities };
}

function reasoningOptions(defaults, requested) {
  if (!record(requested)) return requested;
  const result = { ...defaults, ...requested };
  if (Object.hasOwn(requested, "effort") && !Object.hasOwn(requested, "budgetTokens")) delete result.budgetTokens;
  if (Object.hasOwn(requested, "budgetTokens") && !Object.hasOwn(requested, "effort")) delete result.effort;
  return result;
}

function matchModel(entry, { task, streaming, needs, options, nativeToolTypes }) {
  const { model } = entry;
  const caps = model.capabilities;
  const format = options.responseFormat?.type?.replaceAll?.("_", "-");
  const reasoning = reasoningOptions(model.defaultReasoning, options.reasoning === undefined ? {} : options.reasoning);
  const functionTools = Boolean(options.tools?.length || options.toolChoice);
  const supported = caps.tasks.includes(task) && (!streaming || caps.streaming) &&
    needs.input.every(type => caps.input.includes(type)) && needs.output.every(type => caps.output.includes(type)) &&
    (!caps.outputCombinations || combination(caps.outputCombinations, needs.output)) &&
    (!functionTools || (task === "chat" && !streaming && caps.toolCalling)) &&
    (!nativeToolTypes.length || (task === "chat" && !streaming && nativeToolTypes.every(name => caps.toolTypes.includes(name)) &&
      (model.apiType !== "deepseek-chat-completions" || format === undefined || format === "text"))) &&
    (options.responseFormat === undefined || format === "text" || caps.structuredOutput.includes(format)) &&
    (options.responseFormat === undefined || !needs.output.includes("image")) &&
    supportsReasoning(caps.reasoning, reasoning) &&
    !(model.apiType === "anthropic-messages" && reasoning.budgetTokens >=
      Math.min(options.maxOutputTokens ?? Infinity, model.limits.maxOutputTokens ?? Infinity));
  return supported ? { entry, reasoning, format, functionTools } : undefined;
}

function selectModel({ entries, active, defaults }, request, runtimeError) {
  const selector = request.options.model;
  const match = entry => matchModel(entry, request);
  if (selector && typeof selector === "object") {
    const entry = entries.find(item => targetMatches(item, selector));
    if (!entry) throw runtimeError("MODEL_NOT_FOUND", "Model not found");
    if (!entry.provider.enabled) throw runtimeError("PROVIDER_DISABLED", "Provider is disabled");
    if (!entry.model.enabled) throw runtimeError("MODEL_DISABLED", "Model is disabled");
    const selected = match(entry);
    if (!selected) throw unsupported();
    return selected;
  }
  if (selector !== undefined && !["default", "auto"].includes(selector)) {
    throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", "Model selector is not configured");
  }
  const available = active.map(match).filter(Boolean);
  const preferred = available.find(({ entry }) => targetMatches(entry, defaults[request.task]));
  if (!preferred && !available.length) throw unsupported();
  return preferred ?? available[0];
}

function resolveModelPlan(catalog, message, helpers, { streamChat } = {}) {
  const { options, type } = message;
  const streaming = type.endsWith("Stream");
  const task = streaming ? type.slice(0, -"Stream".length) : type;
  if (!operations.includes(task)) throw helpers.runtimeError("INVALID_INPUT", "Invalid operation");
  const needs = requestNeeds(task, options, helpers);
  const { tool_types: nativeToolTypes = [] } = options;
  if (!Array.isArray(nativeToolTypes) || nativeToolTypes.some(name => !id(name) || name === "function") ||
      new Set(nativeToolTypes).size !== nativeToolTypes.length) {
    throw helpers.runtimeError("INVALID_INPUT", "Invalid protocol tool types");
  }
  const { entry: { model, provider }, reasoning, format, functionTools } = selectModel(catalog,
    { task, streaming, needs, options, nativeToolTypes }, helpers.runtimeError);
  const modelMaxOutputTokens = model.limits.maxOutputTokens;
  const effectiveMaxOutput = Math.min(options.maxOutputTokens ?? Infinity, modelMaxOutputTokens ?? Infinity);
  return {
    task,
    target: { providerId: provider.id, modelId: model.id, upstreamModelId: model.upstreamModelId },
    apiType: model.apiType,
    inputModalities: [...needs.input],
    outputModalities: [...needs.output],
    streaming,
    streamChat: Boolean(task === "chat" && !streaming && streamChat && model.capabilities.streaming),
    reasoning,
    responseFormat: format,
    outputLimit: {
      model: modelMaxOutputTokens,
      effective: task === "image" || effectiveMaxOutput === Infinity ? undefined : effectiveMaxOutput,
      missing: model.apiType === "anthropic-messages" && modelMaxOutputTokens === undefined && options.maxOutputTokens === undefined,
    },
    functionTools,
    nativeToolTypes: [...nativeToolTypes],
  };
}

export { combination, id, modalities, operations, positive, record, resolveModelPlan, supportsReasoning, targetMatches };
