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
            capabilities: { tasks: ["chat", "generate"], input: ["text"], output: ["text"], streaming: true },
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
  const { chunks } = await runtime.handleRequest({ type: "chatStream", options }, origin);
  assert.deepEqual(chunks.map(({ type }) => type), ["text_delta", "done"]);
  assert.equal(chunks[1].response.message.content, "hi");
});

test("multimodal chat routes to a vision model and translates image parts", async () => {
  const origin = "https://site.example";
  const image = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" };
  const messages = [{ role: "user", content: [{ type: "text", text: "Describe this" }, image] }];
  const openAiContent = [
    { type: "text", text: "Describe this" },
    { type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } }
  ];
  const anthropicContent = [
    { type: "text", text: "Describe this" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: image.data } }
  ];
  const runtime = createRuntime({
    readSettings: () => ({ config: {
      authorizedOrigins: [origin],
      providers: [
        { id: "p", url: "https://openai.example/v1", models: [{ id: "text" }, { id: "vision", vision: true }] },
        { id: "a", apiType: "anthropic-messages", url: "https://anthropic.example/v1", models: [{ id: "vision", vision: true }] }
      ],
      slots: { default: { providerId: "p", modelId: "text" } }
    }, credentials: { p: "test-key", a: "test-key" } }),
    ensureEndpointAccess: () => {},
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.model, "vision");
      if (url.endsWith("/messages")) {
        assert.deepEqual(body.messages[0].content, anthropicContent);
        return Response.json({ content: [{ type: "text", text: "image" }] });
      }
      assert.deepEqual(body.messages[0].content, openAiContent);
      return new Response('data: {"choices":[{"delta":{"content":"image"}}]}\n\ndata: [DONE]\n\n');
    }
  });
  const reply = await runtime.handleRequest({ type: "chatStream", options: { messages } }, origin);
  assert.equal(reply.chunks.at(-1).response.message.content, "image");
  const anthropic = await runtime.handleRequest({
    type: "chat", options: { messages, model: { providerId: "a", modelId: "vision" } }
  }, origin);
  assert.equal(anthropic.message.content, "image");
  await assert.rejects(runtime.handleRequest({
    type: "chat", options: { messages, model: { providerId: "p", modelId: "text" } }
  }, origin), { code: "UNSUPPORTED_FEATURE" });
  await assert.rejects(runtime.handleRequest({
    type: "chat", options: { messages: [{ role: "user", content: [{ ...image, data: "bad!" }] }] }
  }, origin), { code: "INVALID_INPUT" });
});

test("image generation and editing use their own model assignment and request formats", async () => {
  const origin = "https://site.example";
  const endpoint = "https://api.openai.com/v1/chat/completions";
  const model = { providerId: "p", modelId: "gpt-image" };
  const image = { type: "image", data: "aW1hZ2U=", mimeType: "image/png" };
  let calls = 0;
  const runtime = createRuntime({
    readConfig: () => ({
      authorizedOrigins: [origin],
      providers: [{ id: "p", url: endpoint, models: [
        { id: "text" },
        { id: "other-image", apiType: "openai-images" },
        { id: model.modelId, apiType: "openai-images" }
      ] }],
      taskDefaults: { image: model }
    }),
    readCredentials: () => ({ p: "test-key" }),
    ensureEndpointAccess: (url) => assert.equal(url, endpoint),
    fetch: async (url, request) => {
      calls++;
      assert.equal(request.headers.Authorization, "Bearer test-key");
      if (calls === 1) {
        assert.equal(url, "https://api.openai.com/v1/images/generations");
        assert.deepEqual(JSON.parse(request.body), { model: model.modelId, prompt: "Draw a cat", size: "1024x1024" });
      } else {
        assert.equal(url, "https://api.openai.com/v1/images/edits");
        assert.equal(request.headers["Content-Type"], undefined);
        assert.equal(request.body.get("model"), model.modelId);
        assert.equal(await request.body.get("image").text(), "image");
      }
      return Response.json({ data: [{ b64_json: image.data }] });
    }
  });
  await assert.rejects(runtime.handleRequest({ type: "image", options: { prompt: "Draw a cat" } }, "https://other.example"),
    { code: "SITE_NOT_AUTHORIZED" });
  const generated = await runtime.handleRequest({ type: "image", options: { prompt: "Draw a cat", size: "1024x1024" } }, origin);
  assert.deepEqual(generated.content, [image]);
  const edited = await runtime.handleRequest({ type: "image", options: { prompt: "Make it blue", image } }, origin);
  assert.deepEqual(edited.content, [image]);
  await assert.rejects(runtime.handleRequest({ type: "chat", options: { model } }, origin), { code: "UNSUPPORTED_FEATURE" });
  assert.equal(calls, 2);
});

test("Gemini catalog uses API key authentication, supported methods, and pagination", async () => {
  const visits = [];
  const catalog = await fetchModelCatalog({
    endpoint: "https://generativelanguage.googleapis.com", apiType: "gemini-generate-content", apiKey: "secret",
    ensureEndpointAccess: async (url) => assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models"),
    fetch: async (url, request) => {
      assert.equal(request.headers["x-goog-api-key"], "secret");
      assert.equal(request.headers.Authorization, undefined);
      visits.push(url);
      return Response.json(visits.length === 1 ? {
        models: [
          { name: "models/gemini-text", displayName: "Gemini", supportedGenerationMethods: ["generateContent"] },
          { name: "models/embed", supportedGenerationMethods: ["embedContent"] }
        ], nextPageToken: "next"
      } : { models: [{ name: "models/gemini-image", supportedGenerationMethods: ["generateContent"] }] });
    }
  });
  assert.equal(visits[1], "https://generativelanguage.googleapis.com/v1beta/models?pageToken=next");
  assert.deepEqual(catalog.map(({ id }) => id), ["gemini-text", "gemini-image"]);
});

const partImage = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" };
const mixedContent = [{ type: "text", text: "First" }, partImage, { type: "text", text: "Last" }];
const generateOptions = { input: [{ type: "text", text: "Describe then draw" }, partImage], outputModalities: ["text", "image"] };
const geminiParts = [{ text: "First" }, { inlineData: { mimeType: "image/png", data: partImage.data } }, { text: "Last" }];
const responseItems = [
  { type: "message", content: [{ type: "output_text", text: "First" }] },
  { type: "image_generation_call", status: "completed", result: partImage.data },
  { type: "message", content: [{ type: "output_text", text: "Last" }] }
];

function generationRuntime(fetch) {
  return createRuntime({
    readConfig: () => ({
      authorizedOrigins: ["https://site.example"],
      providers: [
        { id: "legacy", url: "https://legacy.example/v1", models: [{ id: "text", vision: true }] },
        { id: "openai", url: "https://api.openai.com/v1/chat/completions", models: [
          { id: "responses-text", apiType: "openai-responses" },
          { id: "responses-image", apiType: "openai-responses", vision: true, imageOutput: true },
          { id: "dedicated-image", apiType: "openai-images" }
        ] },
        { id: "google", apiType: "gemini-generate-content", url: "https://generativelanguage.googleapis.com", models: [
          { id: "gemini-text", vision: true },
          { id: "gemini-image", vision: true, imageOutput: true }
        ] }
      ],
      taskDefaults: {
        generate: { providerId: "openai", modelId: "responses-text" },
        image: { providerId: "openai", modelId: "dedicated-image" }
      },
      slots: { default: { providerId: "legacy", modelId: "text" } }
    }),
    readCredentials: () => ({ legacy: "legacy-key", openai: "openai-key", google: "google-key" }),
    ensureEndpointAccess: () => {}, fetch
  });
}

test("generate matches all requested modalities, orders output parts, and supports native image calls", async () => {
  const origin = "https://site.example";
  let requests = 0;
  const runtime = generationRuntime(async (url, request) => {
    requests++;
    const body = JSON.parse(request.body);
    if (url.includes("googleapis")) {
      assert.match(url, /\/v1beta\/models\/gemini-image:generateContent$/);
      assert.equal(request.headers["x-goog-api-key"], "google-key");
      assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: "image/png", data: partImage.data } });
      return Response.json({ responseId: "gemini-1", candidates: [{ content: {
        parts: [{ text: "thinking", thought: true }, ...geminiParts]
      }, finishReason: "STOP" }] });
    }
    if (url.endsWith("/responses")) {
      assert.equal(body.model, "responses-image");
      assert.equal(request.headers.Authorization, "Bearer openai-key");
      assert.equal(body.store, false);
      assert.deepEqual(body.tools, [{ type: "image_generation", output_format: "png" }]);
      assert.deepEqual(body.input[0].content[1], { type: "input_image", image_url: "data:image/png;base64,aW1hZ2U=", detail: "auto" });
      return Response.json({ id: "openai-1", status: "completed", output: responseItems });
    }
    assert.fail("Unexpected URL: " + url);
  });
  const mixed = await runtime.handleRequest({ type: "generate", options: generateOptions }, origin);
  assert.deepEqual(mixed, { id: "openai-1", content: mixedContent, finishReason: "stop" });
  const model = { providerId: "google", modelId: "gemini-image" };
  const gemini = await runtime.handleRequest({ type: "generate", options: { ...generateOptions, model } }, origin);
  assert.deepEqual(gemini, { id: "gemini-1", content: mixedContent, finishReason: "stop" });
  const edited = await runtime.handleRequest({ type: "image", options: { model, prompt: "Edit", image: partImage, size: "1024x1536" } }, origin);
  assert.deepEqual(edited.content, [partImage]);
  await assert.rejects(runtime.handleRequest({
    type: "generate", options: { ...generateOptions, model: { providerId: "openai", modelId: "responses-text" } }
  }, origin), { code: "UNSUPPORTED_FEATURE" });
  await assert.rejects(runtime.handleRequest({ type: "generate", options: { input: "text", outputModalities: ["audio"] } }, origin),
    { code: "INVALID_INPUT" });
  assert.equal(requests, 3);
});

test("native generation streams ordered text and images and detects incomplete streams", async () => {
  const origin = "https://site.example";
  const sse = (events) => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  const runtime = generationRuntime(async (url, request) => {
    const body = JSON.parse(request.body);
    if (url.includes("googleapis")) {
      assert.match(url, /:streamGenerateContent\?alt=sse$/);
      assert.deepEqual(body.generationConfig.responseModalities, ["TEXT", "IMAGE"]);
      return sse([
        { candidates: [{ content: { parts: [{ text: "First" }] } }] },
        { candidates: [{ content: { parts: [geminiParts[1], geminiParts[2]] }, finishReason: "STOP" }] }
      ]);
    }
    assert.equal(body.stream, true);
    if (body.model === "responses-text") return sse([{ type: "response.output_text.delta", delta: "incomplete" }]);
    return sse([
      { type: "response.output_text.delta", output_index: 0, delta: "First" },
      { type: "response.output_item.done", output_index: 0, item: responseItems[0] },
      { type: "response.output_item.done", output_index: 1, item: responseItems[1] },
      { type: "response.output_text.delta", output_index: 2, delta: "Last" },
      { type: "response.completed", response: { status: "completed", output: responseItems } }
    ]);
  });
  const { chunks } = await runtime.handleRequest({ type: "generateStream", options: generateOptions }, origin);
  assert.deepEqual(chunks.map(({ type }) => type), ["text_delta", "content_part", "text_delta", "done"]);
  assert.deepEqual(chunks[1].part, partImage);
  assert.deepEqual(chunks[3].response.content, mixedContent);
  const realTime = [];
  await runtime.handleRequest({
    type: "generateStream", options: { ...generateOptions, model: { providerId: "google", modelId: "gemini-image" } }
  }, origin, { onChunk: (chunk) => realTime.push(chunk) });
  assert.deepEqual(realTime.map(({ type }) => type), ["text_delta", "content_part", "text_delta", "done"]);
  assert.deepEqual(realTime[3].response.content, mixedContent);
  await assert.rejects(runtime.handleRequest({
    type: "generateStream", options: { input: "text", model: { providerId: "openai", modelId: "responses-text" } }
  }, origin), { code: "PROVIDER_ERROR" });
});

test("imageStream selects a streaming image model and returns only image events", async () => {
  const origin = "https://site.example";
  const runtime = generationRuntime(async (url, request) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(request.body);
    assert.equal(body.model, "responses-image");
    assert.equal(body.stream, true);
    assert.equal(body.tools[0].size, "1024x1024");
    assert.deepEqual(body.tool_choice, { type: "image_generation" });
    const events = [
      { type: "response.output_text.delta", output_index: 0, delta: "First" },
      { type: "response.output_item.done", output_index: 1, item: responseItems[1] },
      { type: "response.completed", response: { status: "completed", output: responseItems } }
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  });

  const options = { prompt: "Draw", size: "1024x1024" };
  const { chunks } = await runtime.handleRequest({ type: "imageStream", options }, origin);
  assert.deepEqual(chunks.map(({ type }) => type), ["content_part", "done"]);
  assert.deepEqual(chunks[0].part, partImage);
  assert.deepEqual(chunks[1].response.content, [partImage]);
  await assert.rejects(runtime.handleRequest({
    type: "imageStream", options: { ...options, model: { providerId: "openai", modelId: "dedicated-image" } }
  }, origin), { code: "UNSUPPORTED_FEATURE" });
  await assert.rejects(runtime.handleRequest({ type: "stream", options }, origin), { code: "RUNTIME_UNAVAILABLE" });
});
