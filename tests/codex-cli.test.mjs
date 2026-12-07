import assert from "node:assert/strict";
import test from "node:test";
import { createRuntime } from "../src/core/runtime.js";
import { combineModelSources, createCodexSource } from "../src/hosts/vscode/codex-cli.js";
import { connectionSettings, parseCodexOutput } from "../src/hosts/vscode/codex-process.js";

const site = "https://example.test:8080";
const model = { providerId: "codex-cli", modelId: "default" };
const messages = [{ role: "user", content: "Remember two" }, { role: "assistant", content: "Okay" },
  { role: "user", content: "What number?" }];

test("Codex appears only for authorized pages and requires an explicit selection", async () => {
  const grants = new Set();
  const invocations = [];
  let discoveries = 0;
  const codex = createCodexSource({
    authorized: (origin) => grants.has(origin), executablePath: () => undefined, modelIds: () => ["model-2"],
    detect: async () => { discoveries++; return "codex"; },
    run: async (executable, prompt, modelId) => {
      invocations.push({ executable, prompt, modelId });
      return { content: "Two", usage: { input_tokens: 9, output_tokens: 2 } };
    }
  });
  const builtIn = { list: async () => [{ id: "vscode-lm" }], request: async () => "built-in" };
  const runtime = createRuntime({ modelSource: combineModelSources(builtIn, codex), isAuthorized: () => true });
  assert.deepEqual(await runtime.handleRequest({ type: "list" }, site), [{ id: "vscode-lm" }]);
  const request = { type: "chat", options: { model, messages } };
  await assert.rejects(runtime.handleRequest(request, site), { code: "SITE_NOT_AUTHORIZED" });
  assert.equal(discoveries, 0);
  grants.add(site);
  const catalog = await runtime.handleRequest({ type: "list" }, site);
  assert.deepEqual(catalog.map(({ id }) => id), ["vscode-lm", "codex-cli"]);
  assert.deepEqual(catalog[1].models.map(({ id }) => id), ["default", "model-2"]);
  assert.deepEqual(await runtime.handleRequest({ type: "list" }, "https://example.test"), [{ id: "vscode-lm" }]);
  assert.equal(await runtime.handleRequest({ type: "chat", options: { messages } }, site), "built-in");
  await assert.rejects(runtime.handleRequest({ ...request, options: { ...request.options, model: { ...model, modelId: "missing" } } }, site),
    { code: "MODEL_NOT_FOUND" });
  await assert.rejects(runtime.handleRequest({ ...request, options: { ...request.options, tools: [{ name: "lookup" }] } }, site),
    { code: "UNSUPPORTED_FEATURE" });
  const result = await runtime.handleRequest({ ...request, type: "chatStream" }, site);
  assert.equal(invocations.length, 1);
  assert.match(invocations[0].prompt, /Remember two.*Okay.*What number\?/);
  assert.equal(invocations[0].modelId, "default");
  assert.deepEqual(result.chunks.map(({ type }) => type), ["text_delta", "done"]);
  assert.deepEqual(result.chunks[1].response.usage, { inputTokens: 9, outputTokens: 2, totalTokens: 11 });
  grants.delete(site);
  await assert.rejects(runtime.handleRequest(request, site), { code: "SITE_NOT_AUTHORIZED" });
});

test("Codex propagates page cancellation and releases its active request", async () => {
  const controller = new AbortController();
  let running;
  const started = new Promise((resolve) => { running = resolve; });
  const codex = createCodexSource({
    authorized: () => true, executablePath: () => undefined, modelIds: () => [], detect: async () => "codex",
    run: async (executable, input, modelId, timeout, signal) => {
      if (timeout !== 25) return { content: "complete" };
      running();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
  });
  const request = { type: "chat", options: { model, messages } };
  const result = codex.request(request, { requestTimeoutMs: 25 }, site, { signal: controller.signal });
  await started;
  await assert.rejects(codex.request(request, {}, site), { code: "PROVIDER_ERROR", retryable: true });
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal((await codex.request(request, {}, site)).message.content, "complete");
});

test("Codex parses the final agent message and returns sanitized errors", () => {
  const stdout = [
    { type: "item.completed", item: { type: "agent_message", text: "Working" } },
    { type: "item.completed", item: { type: "agent_message", text: "完成" } },
    { type: "turn.completed", usage: { input_tokens: 2, output_tokens: 1 } }
  ].map((event) => JSON.stringify(event)).join("\r\n");
  assert.deepEqual(parseCodexOutput({ code: 0, stdout, stderr: "" }),
    { content: "完成", usage: { input_tokens: 2, output_tokens: 1 } });
  assert.throws(() => parseCodexOutput({ code: 1, stdout: "", stderr: "401 token=PRIVATE" }),
    (error) => error.code === "PROVIDER_AUTH_FAILED" && !error.message.includes("PRIVATE"));
  assert.throws(() => parseCodexOutput({ code: 0, stdout: "{", stderr: "" }), { code: "PROVIDER_ERROR" });
  assert.throws(() => parseCodexOutput({ code: 0, stdout: '{"type":"turn.started"}', stderr: "" }), { code: "PROVIDER_ERROR" });
});

test("Codex copies provider connection settings without carrying over user tools or putting tokens in arguments", () => {
  const config = {
    model: "example-model", model_provider: "example", mcp_servers: { hidden: { command: "do-not-run" } },
    model_providers: { example: {
      name: "Example", base_url: "https://example.test/v1", wire_api: "responses", experimental_bearer_token: "private-token",
      http_headers: { "X-Auth": "private-header" }
    } }
  };
  const { model, overrides, env } = connectionSettings(config);
  assert.equal(model, "example-model");
  assert.match(overrides.join("\n"), /https:\/\/example\.test\/v1/);
  assert.doesNotMatch(overrides.join("\n"), /private-token|private-header|do-not-run/);
  assert.equal(env.MODORA_CODEX_PROVIDER_TOKEN, "private-token");
  assert.equal(env.MODORA_CODEX_PROVIDER_HEADER_0, "private-header");
  config.model_providers.example.auth = { command: "do-not-run" };
  assert.throws(() => connectionSettings(config), { code: "PROVIDER_NOT_CONFIGURED" });
});
