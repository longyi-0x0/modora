import assert from "node:assert/strict";
import test from "node:test";
import { anthropicPayload } from "../src/core/adapters/anthropic-messages.js";
import { normalizeOpenAi } from "../src/core/adapters/openai-chat-completions.js";
import { publicProviders, repairAssignments, resolveModel } from "../src/core/model-resolver.js";
import { fetchModelCatalog, providerRoute } from "../src/core/provider-connection.js";
import { createRuntime } from "../src/core/runtime.js";

test("resolveModel supports default slot and direct reference", () => {
  const config = {
    providers: [
      {
        id: "p",
        name: "P",
        enabled: true,
        models: [
          {
            id: "m",
            name: "M",
            url: "https://example.com/v1",
            enabled: true,
            toolCalling: true,
            vision: false
          }
        ]
      }
    ],
    slots: {
      default: { providerId: "p", modelId: "m" },
      low: null,
      medium: null,
      high: null,
      xhigh: null
    }
  };

  assert.equal(resolveModel(config).model.id, "m");
  assert.equal(
    resolveModel(config, { providerId: "p", modelId: "m" }).provider.id,
    "p"
  );
  assert.equal(resolveModel(config, "auto").model.id, "m");
  assert.equal(resolveModel(config, "low").model.id, "m");
});

test("routing skips unavailable models, favors the lower tier on ties, and repairs deleted assignments", () => {
  const ref = (modelId) => ({ providerId: "p", modelId });
  const config = {
    providers: [{
      id: "p", enabled: true, url: "https://example.com/v1",
      models: [
        { id: "low", enabled: true }, { id: "high", enabled: true },
        { id: "disabled", enabled: false }, { id: "highest", enabled: true, url: "https://other.example/v1" }
      ]
    }],
    slots: { default: ref("low"), low: ref("low"), medium: ref("disabled"), high: ref("high"), xhigh: ref("highest") }
  };
  assert.equal(resolveModel(config, "medium").model.id, "low");
  assert.throws(() => resolveModel(config, ref("disabled")), { code: "MODEL_DISABLED" });
  config.providers[0].models = config.providers[0].models.filter(({ id }) => !["low", "high"].includes(id));
  repairAssignments(config);
  assert.deepEqual(config.slots, { default: ref("highest"), low: null, medium: ref("disabled"), high: null, xhigh: ref("highest") });
  assert.equal(resolveModel(config, "high").endpoint, "https://other.example/v1");
  assert.equal(resolveModel(config, "low").model.id, "highest");
});

test("catalog uses protocol-specific routes and combines Anthropic pages without re-adding duplicate IDs", async () => {
  assert.equal(providerRoute("https://api.openai.com", "models", "chat-completions", { catalog: true }).href, "https://api.openai.com/v1/models");
  assert.equal(providerRoute("https://api.deepseek.com", "models", "chat-completions", { catalog: true }).href, "https://api.deepseek.com/models");
  assert.equal(providerRoute("https://example.com/v1/chat/completions?version=1", "models", "chat-completions", { catalog: true }).href,
    "https://example.com/v1/models?version=1");
  const visited = [];
  const models = await fetchModelCatalog({
    endpoint: "https://api.anthropic.com", apiType: "anthropic-messages", apiKey: "test-key",
    ensureEndpointAccess: async (url) => assert.equal(url, "https://api.anthropic.com/v1/models"),
    fetch: async (url, options) => {
      visited.push(url);
      assert.equal(options.headers["x-api-key"], "test-key");
      assert.equal(options.redirect, "error");
      return Response.json(visited.length === 1
        ? { data: [{ id: "first", display_name: "First" }], has_more: true, last_id: "first" }
        : { data: [{ id: "first" }, { id: "second" }] });
    }
  });
  assert.match(visited[1], /after_id=first$/);
  assert.deepEqual(models.map(({ id, name }) => [id, name]), [["first", "First"], ["second", "second"]]);
});

test("publicProviders hides secrets and endpoints", () => {
  const listed = publicProviders({
    providers: [
      {
        id: "p",
        name: "P",
        vendor: "customendpoint",
        apiType: "chat-completions",
        enabled: true,
        models: [
          {
            id: "m",
            name: "M",
            url: "https://secret.example/v1",
            enabled: true,
            toolCalling: true,
            vision: false,
            maxInputTokens: 1000
          }
        ]
      }
    ]
  });

  assert.equal(
    JSON.stringify(listed),
    JSON.stringify([
      {
        id: "p",
        name: "P",
        vendor: "customendpoint",
        apiType: "chat-completions",
        models: [
          {
            id: "m",
            name: "M",
            toolCalling: true,
            vision: false,
            maxInputTokens: 1000
          }
        ]
      }
    ])
  );
  assert.equal(JSON.stringify(listed).includes("secret.example"), false);
});

test("openai adapter normalizes tool calls", () => {
  const response = normalizeOpenAi({
    id: "chatcmpl-1",
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [
            {
              id: "call_1",
              function: { name: "create_node", arguments: "{\"name\":\"A\"}" }
            }
          ]
        }
      }
    ],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
  });

  assert.equal(response.finishReason, "tool_calls");
  assert.equal(
    JSON.stringify(response.message.toolCalls[0]),
    JSON.stringify({
      id: "call_1",
      name: "create_node",
      arguments: { name: "A" }
    })
  );
  assert.equal(response.usage.totalTokens, 5);
});

test("anthropic adapter maps system and tool results", () => {
  const payload = anthropicPayload(
    {
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
        { role: "tool", toolCallId: "t1", name: "x", content: "ok" }
      ],
      maxOutputTokens: 128
    },
    { id: "claude" }
  );

  assert.equal(payload.system, "sys");
  assert.equal(payload.model, "claude");
  assert.equal(payload.messages[1].content[0].type, "tool_result");
});

test("a host can run the core with its own storage, permissions, and fetch", async () => {
  const origin = "https://site.example";
  const endpoint = "https://provider.example/v1";
  let endpointAllowed = false;
  const runtime = createRuntime({
    readConfig: async () => ({
      providers: [{ id: "p", models: [{ id: "m", url: endpoint }] }],
      slots: { default: { providerId: "p", modelId: "m" } },
      authorizedOrigins: [origin],
      limits: { maxOutputTokens: 32 }
    }),
    readCredentials: async () => ({ p: "test-key" }),
    ensureEndpointAccess: async (url) => {
      assert.equal(url, endpoint);
      if (!endpointAllowed) {
        throw Object.assign(new Error("Permission required"), { code: "HOST_PERMISSION_REQUIRED" });
      }
    },
    fetch: async (url, request) => {
      assert.equal(url, `${endpoint}/chat/completions`);
      assert.equal(request.headers.Authorization, "Bearer test-key");
      const body = JSON.parse(request.body);
      assert.equal(body.model, "m");
      assert.equal(body.max_tokens, 32);
      if (body.stream) {
        return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n');
      }
      return Response.json({
        id: "response",
        choices: [{ message: { content: "hi" }, finish_reason: "stop" }]
      });
    }
  });

  await assert.rejects(runtime.handleRequest({ type: "list" }, "https://other.example"), {
    code: "SITE_NOT_AUTHORIZED"
  });
  assert.equal((await runtime.handleRequest({ type: "list" }, origin))[0].models[0].id, "m");

  const options = { messages: [{ role: "user", content: "hello" }], maxOutputTokens: 64 };
  await assert.rejects(runtime.handleRequest({ type: "chat", options }, origin), {
    code: "HOST_PERMISSION_REQUIRED"
  });
  endpointAllowed = true;
  assert.equal((await runtime.handleRequest({ type: "chat", options }, origin)).message.content, "hi");
  assert.equal(options.maxOutputTokens, 64);
  const { chunks } = await runtime.handleRequest({ type: "stream", options }, origin);
  assert.deepEqual(chunks.map(({ type }) => type), ["text_delta", "done"]);
  assert.equal(chunks[1].response.message.content, "hi");
});
