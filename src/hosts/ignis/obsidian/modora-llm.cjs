const { Plugin } = require("obsidian");

module.exports = class ModoraPlugin extends Plugin {
  onload() {
    this.lifetime = new AbortController();
    const llm = Object.freeze({
      list: async () => (await this.request("models")).json(),
      chat: async (options) => (await this.request("chat", options ?? {})).json(),
      stream: (options) => this.stream(options ?? {})
    });
    this.registerEvent(this.app.workspace.on("modora:llm", (receive) => {
      if (typeof receive === "function") receive(llm);
    }));
  }

  onunload() {
    this.lifetime.abort();
  }

  async request(path, options) {
    if (this.lifetime.signal.aborted) throw llmError("RUNTIME_UNAVAILABLE");
    const { signal, ...body } = options ?? {};
    const requestSignal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    const headers = options ? { "Content-Type": "application/json" } : undefined;
    const response = await fetch(`/api/ext/modora/${path}`, {
      method: options ? "POST" : "GET", headers, signal: requestSignal, redirect: "error",
      body: options ? JSON.stringify(body) : undefined
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw llmError(payload?.error?.code || `HTTP_${response.status}`);
    }
    return response;
  }

  async *stream(options) {
    const response = await this.request("stream", options);
    if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
      throw llmError("INVALID_STREAM");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop();
        for (const event of events) {
          if (!event.startsWith("data:")) continue;
          const chunk = JSON.parse(event.slice(5));
          if (chunk.type === "error") throw llmError(chunk.error.code);
          yield chunk;
          if (chunk.type === "done") return;
        }
        if (done) throw llmError("STREAM_INTERRUPTED");
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
};

function llmError(code) {
  return Object.assign(new Error(code), { name: "LLMError", code });
}
