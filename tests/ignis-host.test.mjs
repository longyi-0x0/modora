import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { runInNewContext } from "node:vm";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import ignis from "../src/hosts/ignis/index.cjs";

const providerKey = "fake-provider-key";
const secrets = [{ id: "primary-key", sk: providerKey }];
const settings = {
  schemaVersion: 2,
  providers: [{ id: "test", secretId: "primary-key", url: "https://provider.example/v1", models: [{ id: "one" }, { id: "two" }] }],
  slots: { default: { providerId: "test", modelId: "two" } }
};

async function harness(context, config = settings, keys = secrets) {
  const dataDir = await mkdtemp(join(tmpdir(), "modora-ignis-test-"));
  const configPath = join(dataDir, "config.json");
  const secretsPath = join(dataDir, "secrets.json");
  context.after(async () => {
    if (dirname(configPath) === dataDir && dirname(secretsPath) === dataDir) {
      await Promise.all([rm(configPath, { force: true }), rm(secretsPath, { force: true })]);
      await (await import("node:fs/promises")).rmdir(dataDir);
    }
  });
  await writeFile(configPath, JSON.stringify(config));
  await writeFile(secretsPath, JSON.stringify(keys));
  const routes = new Map();
  const plugin = process.env.MODORA_TEST_PACKAGED_IGNIS === "1"
    ? (await import("../dist/modora-ignis/index.js")).default : ignis;
  await plugin.register({ dataDir,
    router: { get: (path, handler) => routes.set(`GET ${path}`, handler), post: (path, handler) => routes.set(`POST ${path}`, handler) }
  });
  return { async request(path, { headers = {}, body, json = true, sink } = {}) {
    const response = Object.assign(sink ?? new EventEmitter(), { statusCode: 200, headers: {}, set(key, value) { this.headers[key] = value; },
      status(status) { this.statusCode = status; return this; }, json(value) { this.body = value; return this; } });
    await routes.get(path)({ get: (name) => headers[name.toLowerCase()], body, is: () => json }, response);
    return response;
  } };
}

test("Ignis lists models without a vault token and rejects cross-origin requests", async (context) => {
  const { request } = await harness(context);
  const fetchMock = context.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected upstream call"); });
  assert.equal((await request("GET /models", { headers: { "sec-fetch-site": "cross-site" } })).statusCode, 403);
  assert.equal((await request("POST /chat", { headers: { origin: "https://other.example", host: "ignis.example" } })).statusCode, 403);
  const result = await request("GET /models");
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.deepEqual(result.body.map(({ models }) => models.map(({ id }) => id)), [["one", "two"]]);
  assert.doesNotMatch(JSON.stringify(result.body), /provider\.example|fake-provider-key|primary-key|slots/);
  const sameOrigin = { "sec-fetch-site": "same-origin", origin: "https://ignis.example", host: "ignis.example" };
  assert.equal((await request("GET /models", { headers: sameOrigin })).statusCode, 200);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("Ignis validates text chat and routes default and explicit models via Modora", async (context) => {
  const { request } = await harness(context);
  const fetchMock = context.mock.method(globalThis, "fetch", async () => Response.json({
    id: "chat-1", choices: [{ message: { content: "reply" }, finish_reason: "stop" }]
  }));
  const messages = [{ role: "user", content: "hello", ignored: "not forwarded" }];
  for (const body of [{ messages, stream: true }, { messages, maxOutputTokens: 2049 },
    { messages: [{ role: "user", content: "字".repeat(12000) }] }]) {
    assert.equal((await request("POST /chat", { body })).statusCode, 400);
  }
  assert.equal((await request("POST /chat", { json: false })).statusCode, 415);
  assert.equal(fetchMock.mock.callCount(), 0);
  const result = await request("POST /chat", { body: { messages } });
  assert.equal(result.body.message.content, "reply");
  const [url, options] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "https://provider.example/v1/chat/completions");
  assert.equal(options.headers.Authorization, `Bearer ${providerKey}`);
  assert.equal(options.redirect, "error");
  assert.deepEqual(JSON.parse(options.body), { model: "two", messages: [{ role: "user", content: "hello" }], max_tokens: 2048, stream: false });
  assert.equal((await request("POST /chat", { body: { model: { providerId: "test", modelId: "one" }, messages } })).statusCode, 200);
  assert.equal(JSON.parse(fetchMock.mock.calls[1].arguments[1].body).model, "one");
  assert.equal((await request("POST /chat", { body: { model: { providerId: "test", modelId: "absent" }, messages } })).statusCode, 404);
});

test("Ignis omits raw upstream errors", async (context) => {
  const { request } = await harness(context);
  context.mock.method(globalThis, "fetch", async () => Response.json({ error: { message: `private: ${providerKey}` } }, { status: 401 }));
  const result = await request("POST /chat", { body: { messages: [{ role: "user", content: "hello" }] } });
  assert.equal(result.statusCode, 502);
  assert.deepEqual(result.body, { error: { code: "UPSTREAM_ERROR" } });
});

test("Ignis forwards vision input and image generation to configured models", async (context) => {
  const config = structuredClone(settings);
  config.providers[0].models[0].vision = true;
  config.providers[0].models.push({ id: "image-model", apiType: "openai-images" });
  const { request } = await harness(context, config);
  const image = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" };
  const fetchMock = context.mock.method(globalThis, "fetch", async (url) => url.endsWith("/images/generations")
    ? Response.json({ data: [{ b64_json: image.data }] })
    : Response.json({ choices: [{ message: { content: "example" }, finish_reason: "stop" }] }));
  const imageResult = await request("POST /image", { body: { prompt: "Draw a circle" } });
  assert.equal(imageResult.statusCode, 200);
  assert.deepEqual(imageResult.body.content, [image]);
  const chatResult = await request("POST /chat", { body: { messages: [{ role: "user", content: [image] }] } });
  assert.equal(chatResult.statusCode, 200);
  assert.equal(chatResult.body.message.content, "example");
  assert.equal(JSON.parse(fetchMock.mock.calls[1].arguments[1].body).model, "one");
});

test("Ignis forwards JSON Object mode and its output budget", async (context) => {
  const { request } = await harness(context);
  const fetchMock = context.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ message: { content: '{"questions":[]}' }, finish_reason: "length" }]
  }));
  const messages = [{ role: "user", content: "Return a JSON object" }];
  for (const responseFormat of [null, "json_object", { type: "json_schema" }, { type: "json_object", extra: true }]) {
    assert.equal((await request("POST /chat", { body: { messages, responseFormat } })).statusCode, 400);
  }
  const responseFormat = { type: "json_object" };
  assert.equal((await request("POST /chat", { body: { messages, responseFormat, maxOutputTokens: 4097 } })).statusCode, 400);
  assert.equal(fetchMock.mock.callCount(), 0);
  const result = await request("POST /chat", { body: { messages, responseFormat, maxOutputTokens: 4096 } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.finishReason, "length");
  assert.deepEqual(JSON.parse(fetchMock.mock.calls[0].arguments[1].body), {
    model: "two", messages, max_tokens: 4096, response_format: responseFormat, stream: false
  });
});

test("Ignis reports when the protocol cannot provide JSON Object mode", async (context) => {
  const config = structuredClone(settings);
  config.providers[0].apiType = "anthropic-messages";
  const { request } = await harness(context, config);
  const fetchMock = context.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected upstream call"); });
  const result = await request("POST /chat", { body: {
    messages: [{ role: "user", content: "Return JSON" }], responseFormat: { type: "json_object" }
  } });
  assert.equal(result.statusCode, 400);
  assert.equal(result.body.error.code, "UNSUPPORTED_RESPONSE_FORMAT");
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("Ignis rejects model-level endpoint overrides on startup", async (context) => {
  const modified = structuredClone(settings);
  modified.providers[0].models[0].url = "https://other.example";
  await assert.rejects(harness(context, modified), /per-model URL overrides are not supported/);
});

test("Ignis rejects missing and duplicate secrets and inline provider keys", async (context) => {
  await assert.rejects(harness(context, settings, []), /missing secret ID/);
  await assert.rejects(harness(context, settings, [...secrets, ...secrets]), /duplicate secret entry/);
  const modified = structuredClone(settings);
  modified.providers[0].sk = "not-a-real-key";
  await assert.rejects(harness(context, modified), /not an inline key/);
});

test("Ignis sends a text delta before upstream completion", { timeout: 3000 }, async (context) => {
  const { request } = await harness(context);
  let upstream;
  const encoder = new TextEncoder();
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(JSON.parse(options.body).stream, true);
    return new Response(new ReadableStream({ start(controller) {
      upstream = controller;
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"早"}}]}\r\n\r\n'));
    } }));
  });
  const sink = Object.assign(new EventEmitter(), {
    flushHeaders() { this.headersSent = true; },
    write(frame) { this.emit("frame", JSON.parse(frame.slice(5))); return true; },
    end() {}
  });
  const firstFrame = once(sink, "frame");
  const pending = request("POST /chat/stream", { sink, body: { messages: [{ role: "user", content: "hello" }] } });
  assert.deepEqual((await firstFrame)[0], { type: "text_delta", text: "早" });
  assert.match(sink.headers["Content-Type"], /^text\/event-stream/);
  const finalFrame = once(sink, "frame");
  upstream.enqueue(encoder.encode('data: {"id":"reply","choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  upstream.close();
  assert.equal((await finalFrame)[0].response.message.content, "早");
  await pending;
});

test("Ignis serves its native mixed generation endpoint and streams image parts", async (context) => {
  const config = structuredClone(settings);
  config.providers[0].apiType = "gemini-generate-content";
  config.providers[0].models[0].imageOutput = true;
  const { request } = await harness(context, config);
  const data = "aW1hZ2U=";
  const upstream = { responseId: "g", candidates: [{ content: {
    parts: [{ text: "First" }, { inlineData: { mimeType: "image/png", data } }]
  }, finishReason: "STOP" }] };
  context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers["x-goog-api-key"], providerKey);
    return url.endsWith("?alt=sse") ? new Response(`data: ${JSON.stringify(upstream)}\n\n`) : Response.json(upstream);
  });
  const body = { input: "Draw a circle and describe it", outputModalities: ["text", "image"] };
  const result = await request("POST /generate", { body });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.content.map(({ type }) => type), ["text", "image"]);
  const frames = [];
  const sink = Object.assign(new EventEmitter(), {
    flushHeaders() { this.headersSent = true; },
    write(frame) { frames.push(JSON.parse(frame.slice(5))); return true; },
    end() {}
  });
  await request("POST /generate/stream", { body, sink });
  assert.deepEqual(frames.map(({ type }) => type), ["text_delta", "content_part", "done"]);
  assert.deepEqual(frames.at(-1).response, result.body);
  frames.length = 0;
  await request("POST /image/stream", { body: { prompt: "Draw a circle" }, sink });
  assert.deepEqual(frames.map(({ type }) => type), ["content_part", "done"]);
  assert.deepEqual(frames.at(-1).response.content, [frames[0].part]);
});

test("the companion shares one llm object, with list, chat and an async stream", async () => {
  const packaged = process.env.MODORA_TEST_PACKAGED_IGNIS === "1";
  const path = packaged ? "../dist/modora-ignis/hosts/ignis/obsidian/dist/modora-llm.js" : "../src/hosts/ignis/obsidian/modora-llm.cjs";
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const workspace = new EventEmitter();
  const module = { exports: {} };
  const calls = [];
  runInNewContext(source, { module, require: () => ({ Plugin: class {
    registerEvent() {}
    addCommand() {}
  } }), AbortController, AbortSignal, TextDecoder, fetch: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/stream")) return new Response('data: {"type":"text_delta","text":"hi"}\n\ndata: {"type":"done"}\n\n', {
      headers: { "Content-Type": "text/event-stream" }
    });
    return Response.json(url.endsWith("/models") ? [] : { message: { content: "hi" } });
  } });
  const plugin = new module.exports();
  plugin.app = { workspace };
  plugin.onload();
  let llm;
  workspace.emit("modora:llm", (value) => { llm = value; });
  workspace.emit("modora:llm", (value) => assert.equal(value, llm));
  assert.equal(llm.stream, undefined);
  const options = { messages: [{ role: "user", content: "hello" }] };
  assert.deepEqual(await llm.list(), []);
  assert.equal((await llm.chat(options)).message.content, "hi");
  await llm.image({ prompt: "Draw a circle" });
  const imageStream = llm.imageStream({ prompt: "Draw a circle" });
  await imageStream.next();
  await imageStream.return();
  await llm.generate({ input: "hello" });
  const generation = llm.generateStream({ input: "hello" });
  assert.equal((await generation.next()).value.text, "hi");
  assert.equal((await generation.next()).value.type, "done");
  assert.equal((await generation.next()).done, true);
  const stream = llm.chatStream(options);
  assert.equal((await stream.next()).value.text, "hi");
  assert.equal((await stream.next()).value.type, "done");
  assert.equal((await stream.next()).done, true);
  assert.deepEqual(calls.map(({ url }) => url), [
    "/api/ext/modora/models", "/api/ext/modora/chat", "/api/ext/modora/image", "/api/ext/modora/image/stream",
    "/api/ext/modora/generate", "/api/ext/modora/generate/stream", "/api/ext/modora/chat/stream"
  ]);
  assert.ok(calls.every(({ options }) => !options.headers?.["X-Modora-Token"]));
  plugin.onunload();
  await assert.rejects(llm.list(), { code: "RUNTIME_UNAVAILABLE" });
});
