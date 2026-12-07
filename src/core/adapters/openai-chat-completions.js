export function openAiPayload(options, model) {
  const messages = options.messages?.map((message) => Array.isArray(message.content)
    ? { ...message, content: message.content.map((part) => part.type === "image"
      ? { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
      : { type: "text", text: part.text }) }
    : message);
  const payload = { model: model.id, messages, temperature: options.temperature, top_p: options.topP, max_tokens: options.maxOutputTokens, tools: options.tools?.map((tool) => ({ type: "function", function: tool })), tool_choice: options.toolChoice, response_format: options.responseFormat };
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

export function normalizeOpenAi(data) {
  const choice = data.choices?.[0] || {};
  return { id: data.id || crypto.randomUUID(), message: { role: "assistant", content: choice.message?.content ?? null, ...(choice.message?.tool_calls ? { toolCalls: choice.message.tool_calls.map((call) => ({ id: call.id, name: call.function?.name || "", arguments: parseArguments(call.function?.arguments) })) } : {}) }, finishReason: normalizeFinishReason(choice.finish_reason), ...(data.usage ? { usage: { inputTokens: data.usage.prompt_tokens || 0, outputTokens: data.usage.completion_tokens || 0, totalTokens: data.usage.total_tokens || 0 } } : {}) };
}

function parseArguments(value) { try { return typeof value === "string" ? JSON.parse(value) : (value || {}); } catch { return {}; } }
function normalizeFinishReason(reason) { return ({ stop: "stop", tool_calls: "tool_calls", length: "length", content_filter: "content_filter" })[reason] || "other"; }
