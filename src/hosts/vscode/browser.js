const world = "modora-extension";
const binding = "modoraSendRequest";
const requestTypes = new Set(["list", "chat", "stream"]);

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
    contexts.clear();
    for (const finish of pending.values()) finish(new Error("内置浏览器连接已关闭。"));
    messages.dispose();
    stopped.dispose();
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
        if (context.name === world && context.uniqueId) contexts.set(context.id, context.uniqueId);
        break;
      }
      case "Runtime.executionContextDestroyed":
        contexts.delete(params.executionContextId);
        break;
      case "Runtime.executionContextsCleared":
        contexts.clear();
        break;
      case "Runtime.bindingCalled":
        if (params.name === binding) void forward(params).catch(() => {});
        break;
    }
  });
  const stopped = session.onDidClose(dispose);

  async function forward({ executionContextId, payload }) {
    const uniqueContextId = contexts.get(executionContextId);
    if (!uniqueContextId) return;
    const request = JSON.parse(payload);
    if (!requestTypes.has(request?.type) || typeof request.requestId !== "string") return;

    const current = await send("Runtime.evaluate", {
      expression: "window === top && /^https?:$/.test(location.protocol) ? location.origin : null",
      uniqueContextId, returnByValue: true
    });
    const origin = current.result.value;
    if (!origin || contexts.get(executionContextId) !== uniqueContextId) return;

    let reply;
    try {
      reply = { ok: true, response: await runtime.handleRequest(request, origin) };
    } catch (error) {
      reply = { ok: false, error: {
        code: error.code || "RUNTIME_UNAVAILABLE",
        message: String(error.message || "运行时错误").replace(/Bearer\s+\S+/gi, "[redacted]"),
        retryable: Boolean(error.retryable)
      } };
    }
    if (contexts.get(executionContextId) !== uniqueContextId) return;
    const result = { source: "modora", target: "modora-page", requestId: request.requestId, ...reply };
    await send("Runtime.evaluate", {
      expression: `window.postMessage(JSON.parse(${JSON.stringify(JSON.stringify(result))}), ${JSON.stringify(origin)})`,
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
      source: `(${installBridge})(${JSON.stringify(binding)})`, worldName: world, runImmediately: true
    });
    scripts.push(bridge.identifier);
    const shim = await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if (window === top && /^https?:$/.test(location.protocol)) {\n${pageSource}\n}`,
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
  if (window !== top || !/^https?:$/.test(location.protocol) || globalThis.modoraBridgeInstalled) return;
  globalThis.modoraBridgeInstalled = true;
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "modora-page") return;
    const { type, options, requestId } = event.data;
    globalThis[name]?.(JSON.stringify({ type, options, requestId }));
  });
}
