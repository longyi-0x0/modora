import assert from "node:assert/strict";
import { test } from "node:test";
import { collectChatToolStream, extendedChatVersion, fetchAnthropicTools, requestPayload, toolConversation, webCitations } from "../src/core/extended-chat.js";

test("adds protocol-specific reasoning and response formats", () => {
  assert.equal(extendedChatVersion, 1);
  assert.deepEqual(requestPayload("chat-completions", { max_tokens: 30 }, { effort: "low" }), {
    reasoning_effort: "low", max_completion_tokens: 30,
  });
  assert.deepEqual(requestPayload("openai-responses", {}, { summary: true }, { type: "json_object" }), {
    reasoning: { effort: undefined, summary: "auto" }, text: { format: { type: "json_object" } },
  });
});

test("continues an Anthropic pause and retains source citations", async () => {
  const bodies = [];
  const responses = [
    { stop_reason: "pause_turn", content: [{ type: "text", text: "first" }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "second" }] },
  ];
  let waits = 0;
  const input = { messages: [{ role: "user", content: "question" }] };
  const { body } = await fetchAnthropicTools(async (_url, { body }) => {
    bodies.push(JSON.parse(body));
    return Response.json(responses.shift());
  }, "https://example.invalid", {}, input, async () => { waits++; });
  assert.equal(waits, 1);
  assert.deepEqual(bodies[1].messages[1], {
    role: "assistant", content: [{ type: "text", text: "first" }],
  });
  assert.deepEqual(body.content.map(item => item.text), ["first", "second"]);
  assert.deepEqual(webCitations([{ url: "https://example.com", title: "Source" },
    { url: "https://example.com/" }, { url: "javascript:alert(1)" }]),
    [{ url: "https://example.com/", title: "Source" }]);
});

test("preserves tool call order, result references and image order", () => {
  const messages = [
    { role: "assistant", content: "", toolCalls: [{ id: "a", name: "read", arguments: {} }] },
    { role: "tool", toolCallId: "a", content: "result" },
    { role: "user", content: [{ type: "image" }] },
  ];
  const image = { type: "image", source: { type: "base64", data: "data", media_type: "image/png" } };
  const result = toolConversation("anthropic-messages", { messages: [{}, {}, { content: [image] }] }, messages);
  assert.deepEqual(result.messages, [
    { role: "assistant", content: [{ type: "tool_use", id: "a", name: "read", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "result" }, image] },
  ]);
});

test("reduces streamed OpenAI tool arguments without changing their order", async () => {
  const deltas = [
    { tool_calls: [{ index: 0, id: "call", function: { name: "read", arguments: "{\"id\":" } }] },
    { tool_calls: [{ index: 0, function: { arguments: "1}" } }] },
  ];
  const frames = deltas.map(delta => "data: " + JSON.stringify({ choices: [{ index: 0, delta }] }) + "\n\n").join("")
    + 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n';
  const reply = await collectChatToolStream(new Response(frames), { anthropic: false, emit() {},
    runtimeError: (code, message) => Object.assign(new Error(message), { code }),
  });
  assert.equal(reply.choices[0].message.tool_calls[0].function.arguments, '{"id":1}');
});
