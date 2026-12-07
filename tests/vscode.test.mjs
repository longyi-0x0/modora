import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "../src/core/runtime.js";
import { createLanguageModelSource } from "../src/hosts/vscode/language-model.js";
import { pageScope } from "../src/hosts/vscode/site-scope.js";

test("VS Code uses a specific file authorization scope and normalizes Windows drive letters", () => {
  const file = "file:///C:/My%20Pages/llm-chat.html";
  assert.equal(pageScope("file:///c:/My%20Pages/llm-chat.html?open=1#chat"), file);
  assert.equal(pageScope(String.raw`file:///C:\My%20Pages\llm-chat.html`), file);
  assert.notEqual(pageScope("file:///C:/My%20Pages/other.html"), file);
  assert.equal(pageScope("file://"), "");
});

test("VS Code uses the HTTP origin, including port, for website authorization", () => {
  assert.equal(pageScope("https://example.com:8443/chat?open=1#chat"), "https://example.com:8443");
  assert.equal(pageScope("about:blank"), "");
});

test("VS Code accepts absolute macOS and Linux file URLs", () => {
  for (const path of ["/Users/dev/llm-chat.html", "/home/dev/llm-chat.html"]) {
    assert.equal(pageScope(`file://${path}?open=1#chat`), `file://${path}`);
  }
});

test("VS Code uses the live model catalog directly for any supported page", async () => {
  class TextPart {
    constructor(value) { this.value = value; }
  }
  class ToolCallPart {
    constructor(callId, name, input) { Object.assign(this, { callId, name, input }); }
  }
  const requests = [];
  const model = {
    vendor: "copilot", id: "model/v1", name: "Editor model", maxInputTokens: 8192,
    capabilities: { supportsToolCalling: true },
    async sendRequest(messages, options) {
      requests.push({ messages, options });
      return { stream: [new TextPart("hello"), ...(options.tools ? [new ToolCallPart("call", "lookup", { value: 1 })] : [])] };
    }
  };
  const auto = { ...model, id: "dynamic-auto", family: "auto", name: "Auto",
    async sendRequest() { return { stream: [new TextPart("Auto model")] }; } };
  let catalog = [model, auto];
  const vscode = {
    lm: { selectChatModels: async () => catalog },
    CancellationTokenSource: class { dispose() {} },
    LanguageModelChatMessage: { User: (content) => ({ content, role: "user" }) },
    LanguageModelChatToolMode: { Required: 2 },
    LanguageModelTextPart: TextPart, LanguageModelToolCallPart: ToolCallPart
  };
  const modelSource = createLanguageModelSource(vscode, { languageModelAccessInformation: { canSendRequest: () => undefined } });
  const origin = "file:///C:/chat.html";
  const runtime = createRuntime({ modelSource, isAuthorized: () => true });
  const [provider] = await runtime.handleRequest({ type: "list" }, origin);
  const ref = { providerId: provider.id, modelId: provider.models[0].id };
  assert.deepEqual(provider.models.map(({ name }) => name), ["Editor model", "Auto"]);
  assert.equal(provider.models[0].toolCalling, true);
  const options = { messages: [{ role: "system", content: "Instructions" }, { role: "user", content: "Question" }] };
  assert.equal((await runtime.handleRequest({ type: "chat", options }, origin)).message.content, "Auto model");
  assert.equal((await runtime.handleRequest({ type: "chat", options }, "https://example.com")).message.content, "Auto model");
  const schema = { type: "object" };
  const stream = await runtime.handleRequest({ type: "chatStream", options: {
    ...options, model: ref, toolChoice: "required", tools: [{ name: "lookup", description: "Look up", parameters: schema }]
  } }, origin);
  assert.deepEqual(requests.at(-1).options.tools[0].inputSchema, schema);
  assert.equal(requests.at(-1).options.toolMode, 2);
  assert.deepEqual(requests.at(-1).messages[0], { role: "user", content: "System instructions:\nInstructions" });
  assert.deepEqual(stream.chunks.map(({ type }) => type), ["text_delta", "tool_call_delta", "done"]);
  assert.equal(stream.chunks.at(-1).response.finishReason, "tool_calls");
  catalog = [model];
  assert.equal((await runtime.handleRequest({ type: "chat", options: { ...options, model: "high" } }, origin)).message.content, "hello");
  catalog = [];
  assert.deepEqual(await runtime.handleRequest({ type: "list" }, origin), []);
  await assert.rejects(runtime.handleRequest({ type: "chat", options }, origin), { code: "MODEL_SLOT_NOT_CONFIGURED" });
  await assert.rejects(runtime.handleRequest({ type: "chat", options: { ...options, model: ref } }, origin), { code: "MODEL_NOT_FOUND" });
});
