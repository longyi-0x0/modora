export const extendedChatVersion = 1;

export function requestPayload(apiType, body, reasoning, format) {
  if (apiType === "openai-responses") {
    if (reasoning.effort !== undefined || reasoning.summary) {
      body.reasoning = { effort: reasoning.effort, summary: reasoning.summary ? "auto" : undefined };
    }
    if (format && format.type !== "text") {
      const schema = format.json_schema;
      body.text = { format: format.type === "json_schema" ? { ...schema, type: format.type } : { type: format.type } };
    }
  } else if (apiType === "deepseek-chat-completions" && reasoning.effort !== undefined) {
    body.reasoning_effort = reasoning.effort;
  } else if (apiType === "chat-completions" && reasoning.effort !== undefined) {
    body.reasoning_effort = reasoning.effort;
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
  } else if (apiType === "anthropic-messages" && reasoning.budgetTokens !== undefined) {
    body.thinking = { type: "enabled", budget_tokens: reasoning.budgetTokens };
  } else if (apiType === "gemini-generate-content" && (reasoning.effort !== undefined || reasoning.budgetTokens !== undefined)) {
    body.generationConfig.thinkingConfig = reasoning.effort === undefined ? { thinkingBudget: reasoning.budgetTokens }
      : { thinkingLevel: reasoning.effort.toUpperCase() };
  }
  return body;
}

export function toolConversation(apiType, payload, messages) {
  if (apiType === "anthropic-messages") {
    const nonSystem = messages.filter(message => message.role !== "system");
    const output = [];
    for (const [index, message] of nonSystem.entries()) {
      if (message.role === "tool") {
        const part = { type: "tool_result", tool_use_id: message.toolCallId, content: message.content };
        if (message.error) part.is_error = true;
        if (nonSystem[index - 1]?.role === "tool") output.at(-1).content.push(part);
        else output.push({ role: "user", content: [part] });
      } else if (message.toolCalls?.length) {
        const content = message.toolReplay?.anthropicContent ?? [
          ...(message.content ? [{ type: "text", text: message.content }] : []),
          ...message.toolCalls.map(call => ({ type: "tool_use", id: call.id, name: call.name, input: call.arguments ?? {} })),
        ];
        output.push({ role: "assistant", content });
      } else if (message.role === "user" && Array.isArray(message.content) && nonSystem[index - 1]?.role === "tool") {
        output.at(-1).content.push(...payload.messages[index].content);
      } else {
        output.push(payload.messages[index]);
      }
    }
    payload.messages = output;
  } else {
    payload.messages = messages.map((message, index) => {
      if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
      if (!message.toolCalls?.length) return payload.messages[index];
      return {
        role: "assistant",
        content: message.content || null,
        ...(payload.messages[index]?.server_tool_calls && { server_tool_calls: payload.messages[index].server_tool_calls }),
        ...(message.toolReplay?.reasoning !== undefined && { reasoning_content: message.toolReplay.reasoning }),
        tool_calls: message.toolCalls.map(call => ({
          id: call.id, type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
        })),
      };
    });
  }
  return payload;
}

export async function fetchAnthropicTools(fetchProvider, url, init, payload, takeRateSlot) {
  const paused = [];
  for (;;) {
    const messages = paused.length ? [...payload.messages, { role: "assistant", content: paused }] : payload.messages;
    const response = await fetchProvider(url, { ...init, body: JSON.stringify({ ...payload, messages }) });
    if (!response.ok) return { response };
    const body = await response.json();
    if (body.stop_reason !== "pause_turn") {
      if (paused.length) body.content = [...paused, ...(body.content ?? [])];
      return { response: Response.json(body), body };
    }
    paused.push(...(body.content ?? []));
    await takeRateSlot(init.signal, true);
  }
}

export function webCitations(sources) {
  const citations = new Map();
  for (const citation of sources) {
    if (typeof citation?.url !== "string") continue;
    let url;
    try { url = new URL(citation.url); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (!citations.has(url.href)) {
      const title = typeof citation.title === "string" && citation.title.trim() ? citation.title : url.href;
      citations.set(url.href, { url: url.href, title });
    }
  }
  return [...citations.values()];
}

export function summaryTexts(output) {
  return (Array.isArray(output) ? output : []).flatMap(item => item.type === "reasoning" && Array.isArray(item.summary)
    ? item.summary.filter(part => part.type === "summary_text" && typeof part.text === "string").map(part => part.text) : []);
}

export function observeSummaries(response, capture) {
  const decoder = new TextDecoder();
  let buffer = "";
  function observe(line) {
    if (!line.startsWith("data:") || !line.includes("response.reasoning_summary_text.done")) return;
    try {
      const event = JSON.parse(line.slice(5));
      if (event.type === "response.reasoning_summary_text.done" && typeof event.text === "string") capture([event.text]);
    } catch {
      // The existing Modora stream decoder handles malformed events.
    }
  }
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) observe(line);
      controller.enqueue(chunk);
    },
    flush() { observe(buffer + decoder.decode()); },
  }));
  return new Response(body, response);
}

async function* streamEvents(body, fail) {
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > 8 * 1024 * 1024) throw fail("模型工具流超过 8 MiB");
    buffer += decoder.decode(chunk, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const value = eventData(frame);
      if (value) yield value;
    }
  }
  const final = eventData(buffer + decoder.decode());
  if (final) yield final;
}

function eventData(frame) {
  return frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
    .map(line => line.slice(5).replace(/^ /, "")).join("\n").trim();
}

function openAiReply(emit, fail) {
  const message = { role: "assistant", content: "" };
  const calls = new Map();
  let id;
  let finish;
  let usage;

  return {
    accept(data) {
      id = data.id ?? id;
      usage = data.usage ?? usage;
      const choice = data.choices?.[0];
      const delta = choice?.delta ?? {};
      if (typeof delta.content === "string" && delta.content) {
        message.content += delta.content;
        emit({ type: "text_delta", text: delta.content });
      }
      if (typeof delta.reasoning_content === "string") {
        message.reasoning_content = (message.reasoning_content ?? "") + delta.reasoning_content;
      }
      for (const key of ["annotations", "server_tool_calls"]) {
        if (Array.isArray(delta[key])) message[key] = delta[key];
      }
      for (const fragment of delta.tool_calls ?? []) {
        const index = fragment.index;
        if (!Number.isSafeInteger(index) || index < 0) throw fail("无效的工具调用序号");
        if (!calls.has(index)) calls.set(index, { type: "function", function: { name: "", arguments: "" } });
        const call = calls.get(index);
        if (typeof fragment.id === "string") call.id = fragment.id;
        for (const key of ["name", "arguments"]) {
          if (typeof fragment.function?.[key] === "string") call.function[key] += fragment.function[key];
        }
      }
      finish = choice?.finish_reason ?? finish;
    },
    result() {
      if (!finish) throw fail("模型工具流未返回结束原因");
      if (calls.size) {
        message.tool_calls = [...calls.keys()].sort((a, b) => a - b).map(index => calls.get(index));
      }
      return { id, choices: [{ message, finish_reason: finish }], usage };
    },
  };
}

function anthropicReply(emit, fail) {
  let message;
  const blocks = new Map();
  const inputs = new Map();
  let complete = false;
  return {
    accept(event) {
      const { type, index, delta } = event;
      switch (type) {
        case "message_start":
          message = event.message;
          break;
        case "content_block_start": {
          const block = { ...event.content_block };
          blocks.set(index, block);
          if (block.type === "text" && block.text) emit({ type: "text_delta", text: block.text });
          break;
        }
        case "content_block_delta": {
          const block = blocks.get(index);
          if (!block) throw fail("模型工具流缺少内容块");
          if (delta.type === "text_delta") {
            block.text += delta.text;
            if (delta.text) emit({ type: "text_delta", text: delta.text });
          } else if (delta.type === "input_json_delta") {
            inputs.set(index, (inputs.get(index) ?? "") + delta.partial_json);
          } else if (delta.type === "citations_delta") {
            (block.citations ??= []).push(delta.citation);
          } else if (delta.type === "thinking_delta") {
            block.thinking = (block.thinking ?? "") + delta.thinking;
          } else if (delta.type === "signature_delta") {
            block.signature = (block.signature ?? "") + delta.signature;
          }
          break;
        }
        case "message_delta":
          Object.assign(message, delta, { usage: { ...message.usage, ...event.usage } });
          break;
        case "message_stop":
          complete = true;
          break;
      }
    },
    result() {
      if (!complete || !message?.stop_reason) throw fail("模型工具流意外中断");
      message.content = [...blocks.keys()].sort((a, b) => a - b).map(index => {
        const block = blocks.get(index);
        if (inputs.get(index)) {
          try { block.input = JSON.parse(inputs.get(index)); }
          catch { throw fail("模型工具流返回了无效的参数"); }
        }
        return block;
      });
      return message;
    },
  };
}

export async function collectChatToolStream(response, { anthropic, emit, runtimeError }) {
  const fail = message => runtimeError("PROVIDER_ERROR", message);
  const reply = anthropic ? anthropicReply(emit, fail) : openAiReply(emit, fail);
  for await (const value of streamEvents(response.body, fail)) {
    if (value === "[DONE]") break;
    let event;
    try { event = JSON.parse(value); } catch { throw fail("模型工具流返回了无效的数据"); }
    if (event.error || event.type === "error") throw fail("模型工具流请求失败");
    reply.accept(event);
  }
  return reply.result();
}
