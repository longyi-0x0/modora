import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const pageSource = await readFile(new URL("../src/hosts/webextension/main-world.js", import.meta.url), "utf8");
const bridgeSource = await readFile(new URL("../src/hosts/webextension/bridge.js", import.meta.url), "utf8");

function bridgeHarness() {
  const listeners = [];
  const messages = [];
  let receive;
  let onDisconnect;
  let disconnected = false;
  const window = {
    addEventListener(type, listener) {
      if (type === "message") listeners.push(listener);
    },
    postMessage(data) {
      queueMicrotask(() => listeners.forEach((listener) => listener({ source: window, data })));
    }
  };
  const port = {
    onMessage: { addListener(listener) { receive = listener; } },
    onDisconnect: { addListener(listener) { onDisconnect = listener; } },
    postMessage(message) { messages.push(message); },
    disconnect() { disconnected = true; onDisconnect(); }
  };
  runInNewContext(pageSource, { window, crypto: webcrypto });
  runInNewContext(bridgeSource, {
    window, crypto: webcrypto, chrome: { runtime: { connect: () => port } },
    setInterval: () => 1, clearInterval: () => {}
  });
  return {
    llm: window.llm,
    messages,
    receive: (message) => receive(message),
    disconnected: () => disconnected
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("web extension exposes generation chunks without waiting for the terminal response", { timeout: 1000 }, async () => {
  const bridge = bridgeHarness();
  const stream = bridge.llm.generateStream({ input: "draw", outputModalities: ["text", "image"] });
  const first = stream.next();
  await tick();
  const [{ requestId }] = bridge.messages;
  assert.equal(bridge.messages[0].type, "generateStream");
  bridge.receive({ requestId, chunk: { type: "text_delta", text: "Here" } });
  assert.equal((await first).value.text, "Here");
  assert.equal(bridge.disconnected(), false);
  const next = stream.next();
  bridge.receive({ requestId, chunk: { type: "content_part", part: { type: "image", data: "eA==" } } });
  assert.equal((await next).value.part.type, "image");
  const terminal = stream.next();
  bridge.receive({ requestId, chunk: { type: "done" } });
  assert.equal((await terminal).value.type, "done");
  assert.equal((await stream.next()).done, true);
  bridge.receive({ requestId, ok: true });
  await tick();
  assert.equal(bridge.disconnected(), true);
  assert.equal(bridge.messages.length, 1);
});

test("stopping iteration cancels an active generation stream", { timeout: 1000 }, async () => {
  const bridge = bridgeHarness();
  const stream = bridge.llm.generateStream({ input: "draw" });
  const first = stream.next();
  await tick();
  const [{ requestId }] = bridge.messages;
  bridge.receive({ requestId, chunk: { type: "text_delta", text: "Here" } });
  await first;
  await stream.return();
  await tick();
  assert.equal(bridge.messages.at(-1).type, "cancel");
  assert.equal(bridge.messages.at(-1).requestId, requestId);
  assert.equal(bridge.disconnected(), true);
});

test("chatStream and imageStream share the live bridge under their own request types", { timeout: 1000 }, async () => {
  for (const [type, options, chunk] of [
    ["chatStream", { messages: [{ role: "user", content: "Hi" }] }, { type: "text_delta", text: "Hi" }],
    ["imageStream", { prompt: "Draw" }, { type: "content_part", part: { type: "image", data: "eA==" } }]
  ]) {
    const bridge = bridgeHarness();
    assert.equal(bridge.llm.stream, undefined);
    const stream = bridge.llm[type](options);
    const first = stream.next();
    await tick();
    const [request] = bridge.messages;
    assert.equal(request.type, type);
    bridge.receive({ requestId: request.requestId, chunk });
    assert.deepEqual((await first).value, chunk);
    await stream.return();
  }
});
