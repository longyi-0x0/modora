import { MODEL_SLOTS, runtimeError } from "../../core/model-resolver.js";

const providerId = "vscode-lm";
const noModels = "VS Code 暂无可用模型。请登录 GitHub Copilot，或在 VS Code 的「管理模型」中添加模型。";
const publicId = ({ vendor, id, family, version }) => encodeURIComponent(JSON.stringify([vendor, id, family, version]));

export function createLanguageModelSource(vscode, context) {
  async function models() {
    try {
      const available = await vscode.lm.selectChatModels();
      return available.filter((model) => context.languageModelAccessInformation.canSendRequest(model) !== false);
    } catch {
      throw runtimeError("PROVIDER_ERROR", "无法读取 VS Code 模型目录，请稍后重试。", true);
    }
  }

  return {
    async list() {
      const available = await models();
      if (!available.length) return [];
      const catalog = new Map(available.map((model) => [publicId(model), {
        id: publicId(model), name: model.name, toolCalling: model.capabilities?.supportsToolCalling === true,
        vision: false, maxInputTokens: model.maxInputTokens,
        capabilities: { tasks: ["chat", "generate"], input: ["text"], output: ["text"], streaming: true }
      }]));
      return [{ id: providerId, name: "VS Code", vendor: "vscode", apiType: "vscode-lm", models: [...catalog.values()] }];
    },

    async request(message, limits) {
      const selector = message.options?.model;
      const available = await models();
      let model;
      if (selector === undefined || selector === "auto" || MODEL_SLOTS.includes(selector)) {
        const candidates = message.options?.tools?.length && message.options.toolChoice !== "none"
          ? available.filter((entry) => entry.capabilities?.supportsToolCalling !== false) : available;
        model = candidates.find(({ id, family }) => id === "auto" || family === "auto") ?? candidates[0];
        if (!model) throw runtimeError("MODEL_SLOT_NOT_CONFIGURED", available.length ? "VS Code 暂无可用的工具调用模型。" : noModels);
      } else {
        model = selector?.providerId === providerId && available.find((entry) => publicId(entry) === selector.modelId);
        if (!model) throw runtimeError("MODEL_NOT_FOUND", "此 VS Code 模型暂不可用，请刷新模型列表。");
      }
      return sendLanguageModel(vscode, model, message, Math.min(Number(limits.requestTimeoutMs) || 120000, 600000));
    }
  };
}

async function sendLanguageModel(vscode, model, message, timeoutMs) {
  const options = message.options || {};
  if (!Array.isArray(options.messages) || !options.messages.length) {
    throw runtimeError("PROVIDER_ERROR", "请提供至少一条聊天消息。");
  }
  const messages = options.messages.map((entry) => toModelMessage(vscode, entry));
  const tools = options.toolChoice === "none" ? undefined : options.tools?.map(({ name, description, parameters }) => ({
    name, description, inputSchema: parameters
  }));
  const requestOptions = {
    justification: "让 VS Code 内置浏览器中的网页通过 Modora 使用此模型。",
    tools,
    toolMode: options.toolChoice === "required" ? vscode.LanguageModelChatToolMode.Required : undefined
  };
  const cancellation = new vscode.CancellationTokenSource();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(runtimeError("REQUEST_TIMEOUT", "VS Code 模型请求超时。", true));
      cancellation.cancel();
    }, timeoutMs);
  });
  try {
    const request = async () => {
      const result = await model.sendRequest(messages, requestOptions, cancellation.token);
      return collectResponse(vscode, result.stream, message.type === "chatStream");
    };
    return await Promise.race([request(), timeout]);
  } catch (error) {
    if (error.name === "LLMError") throw error;
    const known = {
      NoPermissions: ["PROVIDER_AUTH_FAILED", "请在 VS Code 中允许 Modora 使用模型，然后重试。"],
      NotFound: ["MODEL_NOT_FOUND", "此 VS Code 模型暂不可用，请刷新模型列表。"],
      Blocked: ["PROVIDER_ERROR", "VS Code 拒绝了模型请求。请检查账户权限或模型用量。"]
    };
    const [code, detail] = Object.hasOwn(known, error.code) ? known[error.code] :
      ["PROVIDER_ERROR", "VS Code 模型请求失败。请检查模型服务状态和账户用量。"];
    throw runtimeError(code, detail);
  } finally {
    clearTimeout(timer);
    cancellation.dispose();
  }
}

function toModelMessage(vscode, entry) {
  const { LanguageModelChatMessage: message, LanguageModelTextPart: Text, LanguageModelToolCallPart: Call,
    LanguageModelToolResultPart: Result } = vscode;
  switch (entry?.role) {
    case "system": return message.User(`System instructions:\n${entry.content}`);
    case "user": return message.User(entry.content);
    case "assistant": {
      const parts = entry.content == null ? [] : [new Text(entry.content)];
      for (const { id, name, arguments: args } of entry.toolCalls || []) parts.push(new Call(id, name, args));
      return message.Assistant(parts);
    }
    case "tool": return message.User([new Result(entry.toolCallId, [new Text(entry.content)])]);
    default: throw runtimeError("PROVIDER_ERROR", "无法识别聊天消息的角色。");
  }
}

async function collectResponse(vscode, stream, streaming) {
  const chunks = [];
  const toolCalls = [];
  let text = "";
  for await (const part of stream) {
    if (part instanceof vscode.LanguageModelTextPart) {
      text += part.value;
      if (streaming) chunks.push({ type: "text_delta", text: part.value });
    } else if (part instanceof vscode.LanguageModelToolCallPart) {
      const toolCall = { id: part.callId, name: part.name, arguments: part.input };
      toolCalls.push(toolCall);
      if (streaming) chunks.push({ type: "tool_call_delta", toolCall });
    }
  }
  const response = {
    id: crypto.randomUUID(), finishReason: toolCalls.length ? "tool_calls" : "stop",
    message: { role: "assistant", content: text || null, ...(toolCalls.length ? { toolCalls } : {}) }
  };
  if (!streaming) return response;
  chunks.push({ type: "done", response });
  return { chunks };
}
