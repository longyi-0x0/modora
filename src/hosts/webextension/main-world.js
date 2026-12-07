(function () {
  if (window.llm) return;

  const pending = new Map();

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.source !== "modora" || event.data.target !== "modora-page") return;
    const request = pending.get(event.data.requestId);
    if (!request) return;
    if (event.data.chunk) {
      request.onChunk?.(event.data.chunk);
      return;
    }
    pending.delete(event.data.requestId);
    if (event.data.ok) request.resolve(event.data.response);
    else {
      const error = Object.assign(new Error(event.data.error?.message || "LLMError"), event.data.error || {});
      error.name = "LLMError";
      request.reject(error);
    }
  });

  const newRequestId = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");

  function call(type, options, onChunk, requestId = newRequestId()) {
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject, onChunk });
      window.postMessage({ source: "modora-page", type, options, requestId }, "*");
    });
  }

  async function* streamRequest(type, options) {
    const requestId = newRequestId();
    const queue = [];
    let wake;
    let finished = false;
    let completed = false;
    let error;
    const notify = () => { wake?.(); wake = undefined; };
    const push = (chunk) => { queue.push(chunk); notify(); };
    call(type, options, push, requestId).then(
      (result) => { for (const chunk of result?.chunks || []) push(chunk); },
      (failure) => { error = failure; }
    ).finally(() => { finished = true; notify(); });
    try {
      while (true) {
        while (queue.length) {
          const chunk = queue.shift();
          completed = chunk.type === "done";
          yield chunk;
          if (completed) return;
        }
        if (finished) {
          if (error) throw error;
          throw Object.assign(new Error("生成流已中断"), { name: "LLMError", code: "PROVIDER_ERROR", retryable: true });
        }
        await new Promise((resolve) => { wake = resolve; });
      }
    } finally {
      const request = pending.get(requestId);
      if (!finished && !completed && request) {
        pending.delete(requestId);
        request.resolve();
        window.postMessage({ source: "modora-page", type: "cancel", requestId }, "*");
      }
    }
  }

  Object.defineProperty(window, "llm", {
    configurable: false,
    enumerable: false,
    value: Object.freeze({
      chat: (options) => call("chat", options),
      chatStream: (options) => streamRequest("chatStream", options),
      image: (options) => call("image", options),
      imageStream: (options) => streamRequest("imageStream", options),
      generate: (options) => call("generate", options),
      generateStream: (options) => streamRequest("generateStream", options),
      list: () => call("list")
    })
  });
})();
