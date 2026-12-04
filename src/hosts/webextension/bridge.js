(function () {
  const extensionApi = globalThis.browser ?? globalThis.chrome;
  const documentKey = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  const pending = new Set();
  let port;
  let heartbeat;

  function respond(result) {
    pending.delete(result.requestId);
    window.postMessage({ source: "modora", target: "modora-page", ...result }, "*");
    if (!pending.size && port) port.disconnect();
    if (!pending.size) {
      port = null;
      clearInterval(heartbeat);
    }
  }

  function disconnect(failedPort) {
    if (port !== failedPort) return;
    port = null;
    clearInterval(heartbeat);
    for (const requestId of pending) {
      respond({
        requestId, ok: false,
        error: { name: "LLMError", code: "RUNTIME_UNAVAILABLE", message: "Modora 运行时连接已关闭", retryable: true }
      });
    }
  }

  function connect() {
    const connection = extensionApi.runtime.connect({ name: "modora-page" });
    connection.onMessage.addListener(respond);
    connection.onDisconnect.addListener(() => disconnect(connection));
    heartbeat = setInterval(() => connection.postMessage({ type: "heartbeat" }), 20000);
    return connection;
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window || data?.source !== "modora-page" ||
        typeof data.requestId !== "string" || !["list", "chat", "stream"].includes(data.type)) return;
    pending.add(data.requestId);
    try {
      port ??= connect();
      port.postMessage({ type: data.type, options: data.options, requestId: data.requestId, documentKey });
    } catch {
      disconnect(port);
    }
  });

  window.addEventListener("pagehide", () => {
    const connection = port;
    if (connection) {
      disconnect(connection);
      connection.disconnect();
    }
  });
})();
