(function () {
  if (window.llm) return;

  const pending = new Map();

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.source !== "modora" || event.data.target !== "modora-page") return;
    const request = pending.get(event.data.requestId);
    if (!request) return;
    pending.delete(event.data.requestId);
    if (event.data.ok) request.resolve(event.data.response);
    else {
      const error = Object.assign(new Error(event.data.error?.message || "LLMError"), event.data.error || {});
      error.name = "LLMError";
      request.reject(error);
    }
  });

  function call(type, options) {
    return new Promise((resolve, reject) => {
      const requestId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      pending.set(requestId, { resolve, reject });
      window.postMessage({ source: "modora-page", type, options, requestId }, "*");
    });
  }

  async function stream(options) {
    const result = await call("stream", options);
    return (async function* () {
      for (const chunk of result?.chunks || []) yield chunk;
    })();
  }

  Object.defineProperty(window, "llm", {
    configurable: false,
    enumerable: false,
    value: Object.freeze({
      chat: (options) => call("chat", options),
      stream,
      list: () => call("list")
    })
  });
})();
