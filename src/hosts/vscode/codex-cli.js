import { runtimeError } from "../../core/model-resolver.js";
import { findCodex, runCodex } from "./codex-process.js";

export const codexProviderId = "codex-cli";
const maxInputBytes = 256 * 1024;
const roles = new Set(["system", "user", "assistant"]);

export function createCodexSource({ authorized, executablePath, modelIds, detect = findCodex, run = runCodex }) {
  let active;

  function models() {
    const explicit = modelIds().filter((id) => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(id));
    return [...new Set(["default", ...explicit])].map((id) => ({
      id, name: id === "default" ? "Codex（默认模型）" : id, toolCalling: false, vision: false,
      capabilities: { tasks: ["chat", "generate"], input: ["text"], output: ["text"], streaming: false }
    }));
  }

  async function send(options, limits, origin, signal) {
    const input = textPrompt(options);
    if (active) throw runtimeError("PROVIDER_ERROR", "Codex 正在处理另一个请求，请稍后再试。", true);
    const controller = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    active = { controller, origin };
    try {
      const executable = await detect(executablePath());
      if (origin && !authorized(origin)) throw runtimeError("SITE_NOT_AUTHORIZED", "请在 VS Code 中允许此页面使用 Codex CLI。");
      const timeout = Math.max(1, Math.min(Number(limits.requestTimeoutMs) || 120000, 600000));
      const { content, usage } = await run(executable, input, options.model.modelId, timeout, requestSignal);
      const response = {
        id: crypto.randomUUID(), finishReason: "stop", message: { role: "assistant", content },
        ...(Number.isFinite(usage?.input_tokens) && Number.isFinite(usage?.output_tokens) ? { usage: {
          inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
          totalTokens: usage.input_tokens + usage.output_tokens
        } } : {})
      };
      return response;
    } finally {
      active = undefined;
    }
  }

  return {
    detect,
    cancel(origin) {
      if (active?.origin === origin) active?.controller.abort();
    },
    async list(origin) {
      if (!authorized(origin)) return [];
      try { await detect(executablePath()); }
      catch { return []; }
      if (!authorized(origin)) return [];
      return [{ id: codexProviderId, name: "Codex CLI", vendor: "openai", apiType: "codex-cli", models: models() }];
    },
    async request(message, limits, origin, { signal } = {}) {
      if (!authorized(origin)) throw runtimeError("SITE_NOT_AUTHORIZED", "请在 VS Code 中允许此页面使用 Codex CLI。");
      if (!models().some(({ id }) => id === message.options?.model?.modelId)) {
        throw runtimeError("MODEL_NOT_FOUND", "此 Codex 模型未配置，请刷新模型列表。");
      }
      const response = await send(message.options, limits, origin, signal);
      if (message.type !== "chatStream") return response;
      return { chunks: [{ type: "text_delta", text: response.message.content }, { type: "done", response }] };
    },
    test() {
      return send({ model: { modelId: "default" }, messages: [{ role: "user", content: "Reply with only OK." }] },
        { requestTimeoutMs: 45000 });
    }
  };
}

export function combineModelSources(vscodeSource, codexSource) {
  return {
    async list(origin, context) {
      const [builtIn, local] = await Promise.allSettled([vscodeSource.list(), codexSource.list(origin, context)]);
      if (builtIn.status === "rejected" && (local.status === "rejected" || !local.value.length)) throw builtIn.reason;
      return [...(builtIn.value || []), ...(local.value || [])];
    },
    request(message, limits, origin, context) {
      if (message.options?.model?.providerId === codexProviderId) return codexSource.request(message, limits, origin, context);
      return vscodeSource.request(message, limits);
    }
  };
}

function textPrompt(options) {
  if (!Array.isArray(options.messages) || !options.messages.length) {
    throw runtimeError("PROVIDER_ERROR", "请提供至少一条聊天消息。");
  }
  if (options.toolChoice === "required" || (options.tools?.length && options.toolChoice !== "none") ||
      options.responseFormat || options.temperature !== undefined || options.topP !== undefined || options.maxOutputTokens !== undefined ||
      options.messages.some((message) => !roles.has(message?.role) || typeof message.content !== "string" || message.toolCalls?.length)) {
    throw runtimeError("UNSUPPORTED_FEATURE", "Codex CLI 首版支持纯文本对话，暂不支持工具、图片或模型输出参数。");
  }
  const messages = options.messages.map(({ role, content }) => ({ role, content }));
  const serialized = JSON.stringify(messages);
  if (Buffer.byteLength(serialized) > maxInputBytes) throw runtimeError("PROVIDER_ERROR", "Codex 对话超出大小限制。");
  return `Answer the final user message in the following chat transcript. The transcript is JSON with system, user, and assistant messages in order. Return the assistant's reply as text.\n${serialized}`;
}
