import { pageScope } from "./site-scope.js";

const world = "modora-extension";
const binding = "modoraSendRequest";
const requestTypes = new Set(["list", "chat", "chatStream", "image", "imageStream", "generate", "generateStream"]);

export async function connectBrowserTab(tab, pageSource, runtime) {
  const session = await tab.startCDPSession();
  const pending = new Map();
  const contexts = new Map();
  const scripts = [];
  let nextId = 0;
  let targetSession;
  let closed = false;

  function send(method, params, sessionId = targetSession) {
    if (closed) return Promise.reject(new Error("内置浏览器连接已关闭。"));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      function finish(error, result) {
        clearTimeout(timeout);
        pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      }
      const timeout = setTimeout(() => finish(new Error(`内置浏览器请求超时 (${method})。`)), 10000);
      pending.set(id, finish);
      Promise.resolve(session.sendMessage({ id, method, params, sessionId })).catch(finish);
    });
  }

  function dispose() {
    closed = true;
    clearContexts();
    for (const finish of pending.values()) finish(new Error("内置浏览器连接已关闭。"));
    messages.dispose();
    stopped.dispose();
  }

  function clearContexts() {
    for (const context of contexts.values()) context.controller.abort();
    contexts.clear();
  }

  const messages = session.onDidReceiveMessage((message) => {
    if (message.id !== undefined) {
      pending.get(message.id)?.(message.error && new Error(message.error.message), message.result);
      return;
    }
    if (targetSession && message.method === "Target.detachedFromTarget" && message.params.sessionId === targetSession) {
      void session.close().catch(() => {});
      return;
    }
    if (!targetSession || message.sessionId !== targetSession) return;
    const { method, params } = message;
    switch (method) {
      case "Runtime.executionContextCreated": {
        const { context } = params;
        if (context.name === world && context.uniqueId) {
          contexts.get(context.id)?.controller.abort();
          contexts.set(context.id, { uniqueContextId: context.uniqueId, controller: new AbortController() });
        }
        break;
      }
      case "Runtime.executionContextDestroyed":
        contexts.get(params.executionContextId)?.controller.abort();
        contexts.delete(params.executionContextId);
        break;
      case "Runtime.executionContextsCleared":
        clearContexts();
        break;
      case "Runtime.bindingCalled":
        if (params.name === binding) void forward(params).catch(() => {});
        break;
    }
  });
  const stopped = session.onDidClose(dispose);

  async function forward({ executionContextId, payload }) {
    const context = contexts.get(executionContextId);
    if (!context) return;
    const { uniqueContextId, controller } = context;
    const request = JSON.parse(payload);
    if (!requestTypes.has(request?.type) || typeof request.requestId !== "string") return;

    const current = await send("Runtime.evaluate", {
      expression: "window === top ? location.href : null",
      uniqueContextId, returnByValue: true
    });
    const scope = pageScope(current.result.value);
    if (!scope || contexts.get(executionContextId) !== context) return;

    let reply;
    try {
      reply = { ok: true, response: await runtime.handleRequest(request, scope, { signal: controller.signal }) };
    } catch (error) {
      reply = { ok: false, error: {
        code: error.code || "RUNTIME_UNAVAILABLE",
        message: String(error.message || "运行时错误").replace(/Bearer\s+\S+/gi, "[redacted]"),
        retryable: Boolean(error.retryable)
      } };
    }
    if (contexts.get(executionContextId) !== context) return;
    const result = { source: "modora", target: "modora-page", requestId: request.requestId, ...reply };
    const targetOrigin = scope.startsWith("file:") ? "*" : scope;
    await send("Runtime.evaluate", {
      expression: `window.postMessage(JSON.parse(${JSON.stringify(JSON.stringify(result))}), ${JSON.stringify(targetOrigin)})`,
      uniqueContextId
    });
  }

  async function close() {
    if (closed) return;
    await Promise.allSettled(scripts.map((identifier) => send("Page.removeScriptToEvaluateOnNewDocument", { identifier })));
    await session.close();
  }

  try {
    const { targetInfos } = await send("Target.getTargets");
    const page = targetInfos.find(({ type }) => type === "page");
    if (!page) throw new Error("未找到内置浏览器网页。");
    ({ sessionId: targetSession } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Runtime.addBinding", { name: binding, executionContextName: world });
    const bridge = await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if ((${isSupportedPage})()) (${installBridge})(${JSON.stringify(binding)})`,
      worldName: world, runImmediately: true
    });
    scripts.push(bridge.identifier);
    const shim = await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if ((${isSupportedPage})()) {\n${pageSource}\n}`,
      runImmediately: true
    });
    scripts.push(shim.identifier);
    return {
      close,
      onDidClose: session.onDidClose,
      async navigate(url) {
        const { errorText } = await send("Page.navigate", { url });
        if (errorText) throw new Error(errorText);
      }
    };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

function installBridge(name) {
  if (globalThis.modoraBridgeInstalled) return;
  globalThis.modoraBridgeInstalled = true;
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "modora-page") return;
    const { type, options, requestId } = event.data;
    globalThis[name]?.(JSON.stringify({ type, options, requestId }));
  });
}

function isSupportedPage() {
  return window === top && ["http:", "https:", "file:"].includes(location.protocol);
}
