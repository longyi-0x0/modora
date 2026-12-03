function anthropicPayload(options, model) {
  const system = options.messages.filter((item) => item.role === "system").map((item) => item.content).join("\n") || undefined;
  const messages = options.messages.filter((item) => item.role !== "system").map((item) => ({ role: item.role === "tool" ? "user" : item.role, content: item.role === "tool" ? [{ type: "tool_result", tool_use_id: item.toolCallId, content: item.content }] : item.content }));
  const payload = { model: model.id, messages, system, max_tokens: options.maxOutputTokens || 4096, temperature: options.temperature, top_p: options.topP, tools: options.tools?.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })), tool_choice: options.toolChoice && { type: options.toolChoice === "auto" ? "auto" : "any" } };
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

function normalizeAnthropic(data) {
  const text = data.content?.filter((item) => item.type === "text").map((item) => item.text).join("") || null;
  const toolCalls = data.content?.filter((item) => item.type === "tool_use").map((item) => ({ id: item.id, name: item.name, arguments: item.input || {} }));
  return { id: data.id || crypto.randomUUID(), message: { role: "assistant", content: text, ...(toolCalls?.length ? { toolCalls } : {}) }, finishReason: data.stop_reason === "tool_use" ? "tool_calls" : data.stop_reason === "max_tokens" ? "length" : "stop", ...(data.usage ? { usage: { inputTokens: data.usage.input_tokens || 0, outputTokens: data.usage.output_tokens || 0, totalTokens: (data.usage.input_tokens || 0) + (data.usage.output_tokens || 0) } } : {}) };
}

globalThis.ModoraAnthropic = { anthropicPayload, normalizeAnthropic };
