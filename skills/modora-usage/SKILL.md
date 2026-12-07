---
name: modora-usage
description: >-
  Use Modora's window.llm browser API for chat, stream, images, and model listing on
  authorized web pages. Apply when building AI web prototypes that should call
  models through Modora in Chrome, Edge, Safari, or the VS Code Integrated
  Browser without shipping API keys or a backend proxy.
---

# Modora 网页 LLM 使用

当网页需要调用大模型时，优先使用 Modora 注入的 `window.llm`。不要让网页保存 API Key、Endpoint 或供应商认证头；也不要为此新建后端模型代理，除非用户明确要求。

## 前置条件

1. 用户已安装 Modora 扩展。
2. VS Code 内置浏览器直接使用 VS Code 模型目录，支持的顶层页面默认可用。若 VS Code 弹出模型访问提示，请用户按提示确认。
3. Chrome、Edge 和 Safari 使用 Modora 扩展内配置的 Provider 和站点授权。若出现 `SITE_NOT_AUTHORIZED`，提示用户在 Modora 设置页授权当前 Origin。若出现 `HOST_PERMISSION_REQUIRED`，提示用户重新保存模型的服务地址。

在 VS Code 中，用 `Modora: 打开内置浏览器` 打开 HTTP(S) 网页或 `file:///` 本地网页。若 `window.llm` 未出现，请确认 VS Code 退出后通过 `code --enable-proposed-api=longyi-0x0.modora-vscode` 重新启动。

## 公开 API

公开方法：

| API | 用途 |
|---|---|
| `await llm.list()` | 获取已启用 Provider/Model 目录 |
| `await llm.chat(options)` | 一次性完整响应 |
| `llm.chatStream(options)` | 异步迭代对话回复 |
| `await llm.image(options)` | 图片生成、编辑 |
| `llm.imageStream(options)` | 异步迭代图片生成结果 |
| `await llm.generate(options)` | 生成文字、图片或混合内容 |
| `llm.generateStream(options)` | 异步迭代生成的文字和图片 |

不要假设存在 `llm.get`、`llm.models` 或其他命名空间。

## 模型选择

`model` 支持：

- 省略：使用插件内部 `default` Slot
- `"default" | "low" | "medium" | "high" | "xhigh"`：使用对应 Slot
- `{ providerId, modelId }`：直连用户配置的实际模型

网页可保存模型选择，但只能保存 `{ providerId, modelId }`。

```javascript
const providers = await llm.list();
const selectedModel = {
  providerId: providers[0].id,
  modelId: providers[0].models[0].id
};

const result = await llm.chat({
  model: selectedModel,
  messages: [
    { role: "system", content: "你是助手。" },
    { role: "user", content: "你好" }
  ]
});
```

`llm.list()` 不会返回 API Key、Endpoint URL 或 Slot 映射。

使用各模型的 `capabilities.tasks`、`capabilities.input` 和 `capabilities.output` 筛选支持当前任务的模型。VS Code 宿主目前仅提供文本模型。

## 图片

图像输入模型支持以下消息格式：

```js
const image = { type: "image", mimeType: "image/png", data: pngBase64 };
await llm.chat({ messages: [{ role: "user", content: [
  { type: "text", text: "解释这张图片" }, image
] }] });
```

图片生成使用支持 `image` 任务的模型：

```js
const { content } = await llm.image({ prompt: "一座雪山", size: "1024x1024" });
const part = content[0];
const src = part.url ?? `data:${part.mimeType};base64,${part.data}`;
```

编辑时额外传入 `image` 参数。未指定模型时使用图片任务的默认模型。

支持流式生图的模型可通过 `llm.imageStream(options)` 逐张交付图片。读取 `content_part` 事件的 `part` 字段。

## 图文混合生成

```js
const options = { input: "写一个带插图的故事", outputModalities: ["text", "image"] };
const result = await llm.generate(options);
for (const part of result.content) {
  if (part.type === "text") console.log(part.text);
  if (part.type === "image") console.log(part.mimeType);
}
```

输入可以是字符串或内容块数组。需要逐段显示时，用 `for await (const chunk of llm.generateStream(options))`。事件类型为 `text_delta`、`content_part` 和 `done`，最后一个事件的 `response` 包含完整结果。

## 流式输出

```javascript
const stream = llm.chatStream({
  model: "high",
  messages: [{ role: "user", content: "解释系统思维" }]
});

for await (const chunk of stream) {
  if (chunk.type === "text_delta") {
    // 追加 chunk.text
  }
  if (chunk.type === "done") {
    // 使用 chunk.response
  }
}
```

## 工具调用边界

- 把工具定义放进 `tools`。
- Modora 只做协议转换，不执行工具。
- 收到 `message.toolCalls` 后，由网页自己的 Agent Loop 执行工具。
- 把结果以 `role: "tool"` 消息回传。

## 错误处理

捕获后检查：

- `error.name === "LLMError"`
- `error.code`
- `error.retryable`

常见代码：`RUNTIME_UNAVAILABLE`、`SITE_NOT_AUTHORIZED`、`HOST_PERMISSION_REQUIRED`、`MODEL_NOT_FOUND`、`MODEL_SLOT_NOT_CONFIGURED`、`PROVIDER_DISABLED`、`MODEL_DISABLED`、`PROVIDER_AUTH_FAILED`、`RATE_LIMITED`、`REQUEST_TIMEOUT`、`PROVIDER_ERROR`。

对 `MODEL_NOT_FOUND` / `MODEL_DISABLED`：重新调用 `llm.list()` 并让用户改选模型。不要向用户展示认证头或密钥内容。

## 不要做的事

- 不要在网页本地存储或请求用户输入供应商 API Key。
- 不要实现 Modora 已提供的模型代理层。
- 不要把 Agent Loop、Memory、工具执行放进扩展假设里；这些由网页负责。
- 不要依赖 Slot 映射细节；Slot 是插件内部配置。
