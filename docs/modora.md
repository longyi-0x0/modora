# Modora

## Browser LLM Runtime — 设计书

- **项目名称：** Modora
- **中文定位：** 网页 LLM 运行时
- **文档版本：** v1.0
- **状态：** 第一版设计基线
- **产品形态**是可由不同宿主调用的核心与 Manifest V3 浏览器扩展。

> **Modora：给任意获得授权的网页提供一个由用户配置、由浏览器扩展托管的 LLM API。**
>
> 网页负责 Agent 和业务逻辑；插件负责模型资源、凭据、路由和调用。

---

# 1. 产品定位

## 1.1 要解决的问题

开发者制作 AI 网页原型时，通常需要先准备后端服务、模型代理、API Key 管理和不同模型供应商的 SDK。对于验证交互和业务流程的原型而言，这些工作往往过重。

Modora 希望把这些基础能力移入浏览器扩展：用户在插件中配置自己的模型服务和 API Key，获得授权的网页便可以通过统一的 JavaScript API 调用模型。

目标体验：

1. 用户安装 Modora。
2. 用户在插件设置中添加供应商、API Key 和模型。
3. 用户配置 `default / low / medium / high / xhigh` 五个逻辑模型入口。
4. 用户授权某个网页使用 Modora。
5. 网页直接调用 `window.llm`，不需要自己的模型代理后端。

## 1.2 核心原则

1. **网页只依赖稳定 API。** 网页不需要了解底层供应商协议和凭据存储方式。
2. **模型资源与模型入口分离。** Provider/Model 是真实资源；Slot 是便捷的逻辑入口。
3. **网页负责模型选择。** 插件提供可选模型目录，网页可以自己渲染模型选择界面并保存用户的选择。
4. **插件负责实际路由。** Slot 到真实模型的映射只保存在扩展内部。
5. **API Key 不进入网页环境。** 网页只能请求模型调用，不能读取凭据。
6. **插件不实现 Agent。** Agent Loop、工具执行、Memory 和业务流程均由网页自行实现。
7. **第一版只提供浏览器扩展。** 暂不考虑 npm 包、Node SDK 或其他运行环境兼容。

## 1.3 非目标

Modora 第一版不是 Agent 框架，不负责：

- Agent Loop 或任务规划。
- 工具实际执行。
- 对话历史和 Memory。
- 多 Agent 编排。
- RAG 或知识库。
- 应用 UI 和业务状态管理。
- 网页项目的构建、部署或托管。

---

# 2. 核心概念与配置模型

Modora 将模型配置分成两层。

## 2.1 第一层：Provider 与 Models

这是用户真正管理的模型资源目录，结构为 Provider 数组，每个 Provider 内部包含一个 Models 数组。

```text
Providers
├── Provider A
│   ├── API Key
│   ├── Vendor
│   ├── API Type
│   └── Models
│       ├── Model A
│       └── Model B
│
└── Provider B
    ├── API Key
    ├── Vendor
    ├── API Type
    └── Models
        └── Model C
```

**Provider** 描述一次供应商连接，包括供应商类型、API Key 和 API 协议。

**Model** 描述该 Provider 下的一个具体模型，包括模型 ID、显示名称、调用 URL 和能力信息。

同一个 Provider 可以配置多个 Model。不同 Provider 可以存在相同的 Model ID；模型的唯一定位由 `providerId + modelId` 共同组成。

## 2.2 第二层：Model Slots

插件固定提供五个逻辑模型入口：

| Slot | 含义 |
|---|---|
| `default` | 默认调用入口 |
| `low` | 低成本/轻量任务入口 |
| `medium` | 常规任务入口 |
| `high` | 高能力任务入口 |
| `xhigh` | 更高能力任务入口 |

这些名称只是逻辑入口，不是具体模型，也不是模型资源目录。

每个 Slot 都可以独立指向任意 Provider 下的任意 Model：

```text
default  → Provider A / Model 1
low      → Provider B / Model 2
medium   → Provider A / Model 1
high     → Provider A / Model 3
xhigh    → Provider C / Model 4
```

约束：

- 五个 Slot 彼此独立，允许多个 Slot 指向同一个实际模型。
- Slot 可以暂时不配置。
- `default` 是独立入口，不是 `low / medium / high / xhigh` 中任意一个入口的别名。
- 用户可以在插件设置中修改映射；网页代码不需要随之修改。
- Slot 映射属于插件内部配置，不通过公开 API 列出。

---

# 3. 公开 JavaScript API

网页通过以下全局对象访问运行时：

```javascript
window.llm
```

当前公开 API：

| API | 职责 |
|---|---|
| `llm.chat()` | 普通模型调用 |
| `llm.chatStream()` | 流式对话 |
| `llm.image()` | 图片生成与编辑，返回有类型的内容数组 |
| `llm.imageStream()` | 流式图片生成与编辑 |
| `llm.generate()` | 一次性返回文字、图片或混合内容 |
| `llm.generateStream()` | 逐段接收生成的内容 |
| `llm.list()` | 获取已配置的 Provider 和 Model 目录 |

不提供 `llm.get()`，也不设置 `llm.models` 命名空间。

## 3.1 模型选择器

模型调用支持逻辑入口和实际模型两种选择方式。

```typescript
type ModelSlot =
  | "auto"
  | "default"
  | "low"
  | "medium"
  | "high"
  | "xhigh";

interface ModelReference {
  providerId: string;
  modelId: string;
}

type ModelSelector = ModelSlot | ModelReference;
```

规则：

- 不传 `model` 时使用 Auto。`"auto"` 和 `"default"` 都会选择 Auto。
- 传入字符串：使用对应 Slot。
- 传入 `{ providerId, modelId }`：直接调用指定的实际模型，不经过 Slot 映射。

## 3.2 `llm.chat(options)`

普通模型调用，返回完整响应。

```typescript
interface ChatOptions {
  model?: ModelSelector;
  messages: Message[];
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  tools?: ToolDefinition[];
  toolChoice?: "auto" | "none" | "required";
  responseFormat?: ResponseFormat;
  signal?: AbortSignal;
}
```

示例：

```javascript
// 使用 default Slot
const result = await llm.chat({
  messages: [
    { role: "user", content: "你好" }
  ]
});

// 使用逻辑入口
const analysis = await llm.chat({
  model: "high",
  messages: [
    { role: "user", content: "分析这个系统架构" }
  ]
});

// 直接指定用户在网页 UI 中选中的实际模型
const response = await llm.chat({
  model: {
    providerId: "deepseek",
    modelId: "deepseek-flash"
  },
  messages: [
    { role: "user", content: "你好" }
  ]
});
```

### 返回类型

```typescript
interface ChatResponse {
  id: string;
  message: {
    role: "assistant";
    content: string | null;
    toolCalls?: ToolCall[];
  };
  finishReason:
    | "stop"
    | "tool_calls"
    | "length"
    | "content_filter"
    | "other";
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}
```

响应不包含 API Key、认证头或 Slot 到实际模型的内部映射。Provider 的原始响应由 Adapter 转换为统一结构。

## 3.3 `llm.chatStream(options)`

流式调用与 `chat()` 使用相同的参数结构。返回一个可异步迭代的流。

```typescript
type StreamChunk =
  | {
      type: "text_delta";
      text: string;
    }
  | {
      type: "tool_call_delta";
      toolCall: Partial<ToolCall>;
    }
  | {
      type: "done";
      response: ChatResponse;
    };
```

示例：

```javascript
const stream = llm.chatStream({
  model: "high",
  messages: [
    { role: "user", content: "解释系统思维" }
  ]
});

for await (const chunk of stream) {
  if (chunk.type === "text_delta") {
    console.log(chunk.text);
  }
}
```

约定：

- `text_delta`：文本增量。
- `tool_call_delta`：工具调用增量。
- `done`：流结束，并携带完整响应和用量信息。
- 流中发生错误时，异步迭代应以统一 `LLMError` 结束。
- 支持通过 `AbortSignal` 取消请求。

## 3.4 `llm.list()`

返回用户已配置、启用的 Provider 和 Model 目录，供网页渲染模型选择器。

```typescript
interface ProviderInfo {
  id: string;
  name: string;
  vendor: string;
  apiType: string;
  models: ModelInfo[];
}

interface ModelInfo {
  id: string;
  name: string;
  toolCalling: boolean;
  vision: boolean;
  capabilities: {
    tasks: Array<"chat" | "image" | "generate">;
    input: Array<"text" | "image">;
    output: Array<"text" | "image">;
    outputCombinations?: Array<Array<"text" | "image">>;
    streaming: boolean;
  };
  maxInputTokens?: number;
  maxOutputTokens?: number;
}

type ProviderList = ProviderInfo[];
```

示例：

```javascript
const providers = await llm.list();
```

返回示意：

```javascript
[
  {
    id: "deepseek",
    name: "DeepSeek",
    vendor: "customendpoint",
    apiType: "chat-completions",
    models: [
      {
        id: "deepseek-flash",
        name: "DeepSeek Flash",
        toolCalling: true,
        vision: false,
        maxInputTokens: 1048576,
        maxOutputTokens: 16000
      }
    ]
  },
  {
    id: "aliyun",
    name: "Aliyun Custom Endpoint",
    vendor: "customendpoint",
    apiType: "chat-completions",
    models: [
      {
        id: "qwen-flash",
        name: "Qwen Flash",
        toolCalling: true,
        vision: true,
        maxInputTokens: 1000000,
        maxOutputTokens: 16000
      }
    ]
  }
]
```

`llm.list()` 的返回边界：

- 返回 Provider ID、名称、Vendor、API Type 和 Model 目录。
- 返回模型能力元数据，供网页展示和选择。
- 不返回 API Key、Secret、Credential 引用或认证头。
- 不返回模型 Endpoint URL。
- 不返回 `default / low / medium / high / xhigh` 的 Slot 映射。
- 不返回插件设置页面中的其他内部配置。
- 目录只代表插件中配置的可用条目，不代表已验证供应商当前在线；连接测试属于插件配置界面的能力。

网页保存模型选择时，只需保存 `providerId` 和 `modelId`：

```javascript
const selectedModel = {
  providerId: "deepseek",
  modelId: "deepseek-flash"
};

await llm.chat({
  model: selectedModel,
  messages
});
```

网页不需要每次调用前重新执行 `llm.list()`。当用户删除或禁用模型后，旧选择在下次调用时会得到明确错误。

---

# 4. Message 与 Tool Calling

## 4.1 Message

聊天消息类型：

```typescript
type Message =
  | {
      role: "system";
      content: string;
    }
  | {
      role: "user";
      content: string | ContentPart[];
    }
  | {
      role: "assistant";
      content?: string | null;
      toolCalls?: ToolCall[];
    }
  | {
      role: "tool";
      toolCallId: string;
      name: string;
      content: string;
    };
```

当前支持的内容块：

```typescript
type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };
```

`data` 是不含 data URL 前缀的 Base64。OpenAI Chat Completions 和 Anthropic Messages 的图像输入支持 PNG、JPEG、WebP、GIF（具体格式受模型限制）。请求中的 Base64 图像数据合计最多 14 MiB。旧的文本消息仍可直接使用字符串。

模型目录中的 `capabilities` 对象声明 `tasks`、`input`、`output`、`streaming`。运行时在自动选择对话模型时会筛选图像输入能力。显式指定不支持任务或输入的模型会收到 `UNSUPPORTED_FEATURE`。

## 4.1.1 图片生成

```typescript
type ImageOptions = {
  model?: ModelSelector;
  prompt: string;
  size?: "auto" | "1024x1024" | "1024x1536" | "1536x1024";
  image?: Extract<ContentPart, { type: "image" }>;
};

type ImageResult = {
  id: string;
  content: Array<Extract<ContentPart, { type: "image" }> | { type: "image"; url: string }>;
};
```

`llm.image(options)` 返回 Promise，传入 `image` 时使用图片编辑接口。支持 GPT Image 的模型配置 `apiType: "openai-images"`，凭据与基础地址沿用 Provider。默认模型由 `taskDefaults.image` 指定，未指定时使用第一个已启用且支持生图的模型。

`llm.imageStream(options)` 使用相同的参数，通过异步迭代返回图片 `content_part` 和 `done`。选用具备流式图片输出能力的 Gemini 或 OpenAI Responses 模型时可用，`done.response` 使用下节定义的 `GenerateResult` 格式。

## 4.1.2 通用生成

```typescript
type GenerateOptions = {
  model?: "default" | "auto" | ModelReference;
  input: string | ContentPart[];
  outputModalities?: Array<"text" | "image">;
  maxOutputTokens?: number;
};

type GenerateResult = {
  id: string;
  content: Array<ContentPart | { type: "image"; url: string }>;
  finishReason: "stop" | "length" | "content_filter" | "other";
};

type GenerateEvent =
  | { type: "text_delta"; text: string }
  | { type: "content_part"; part: Extract<ContentPart, { type: "image" }> }
  | { type: "done"; response: GenerateResult };
```

省略 `outputModalities` 时请求文字。调用方按返回的 `content` 顺序渲染，并检查 `finishReason`。供应商实际返回的内容受生成结果和过滤策略影响。

`llm.generateStream(options)` 返回异步可迭代对象。浏览器扩展通过网页桥接逐段交付事件，Ignis 使用 SSE。中途停止浏览器扩展或 Ignis 的流式迭代会取消对应请求。OpenAI Images 只支持完整结果。VS Code 和 Codex CLI 只提供文字生成。

路由按请求的输出组合和输入模态选择模型。优先选取 `taskDefaults.generate` 中配置的兼容模型，随后按单一图片或文字请求尝试对应的默认模型，再从模型目录匹配。显式指定的模型缺少能力时返回 `UNSUPPORTED_FEATURE`。

OpenAI Responses 和 Gemini 模型需要设置 `imageOutput: true` 才能路由图片生成。Gemini 图片模型的目录项声明图片及图文组合，Gemini 的 `llm.image()` 尺寸映射为对应的宽高比。旧有 Chat Completions、Anthropic 和 OpenAI Images 模型可按各自能力处理单一输出模态。

## 4.2 Tool Definition

```typescript
interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
```

`parameters` 使用 JSON Schema 描述工具参数。

## 4.3 Tool Call

```typescript
interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
```

## 4.4 Tool Calling 边界

插件只负责把工具定义转换成 Provider 所需格式，并将模型返回的工具调用转换成统一结构。插件不执行工具。

```javascript
const result = await llm.chat({
  messages,
  tools: [
    {
      name: "create_node",
      description: "在画板上创建一个系统要素",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" }
        },
        required: ["name"]
      }
    }
  ]
});

if (result.message.toolCalls) {
  // 由网页自己的 Agent Harness 执行工具
}
```

工具调用结果由网页作为 `role: "tool"` 消息重新传给模型。Agent Loop 始终由网页控制。

## 4.5 Structured Output

`responseFormat` 用于表达结构化输出要求。第一版可以先支持 Provider 能力的公共子集，例如 JSON Object；JSON Schema 等高级形式按 Adapter 的实际支持情况逐步增加。

---

# 5. 插件内部配置

## 5.1 Provider 配置

```typescript
interface ProviderConfig {
  id: string;
  name: string;
  vendor: string;
  apiKey: string; // 实际配置中保存 Secret 引用，不保存明文
  apiType: string;
  url?: string;
  autoRefresh?: boolean;
  enabled: boolean;
  models: ModelConfig[];
}
```

字段说明：

| 字段 | 含义 |
|---|---|
| `id` | Provider 的稳定唯一 ID |
| `name` | UI 显示名称 |
| `vendor` | Provider 接入类型，例如 `customendpoint` |
| `apiKey` | 凭据引用；实际 Secret 单独存储 |
| `apiType` | API 协议类型，例如 `chat-completions` |
| `url` | 服务商 API 基础地址 |
| `autoRefresh` | 每小时读取模型目录并加入新模型 |
| `enabled` | 是否启用该 Provider |
| `models` | 该 Provider 下的模型数组 |

`vendor` 描述接入适配类型，`apiType` 描述请求协议。两者不能混为一个字段。

## 5.2 Model 配置

```typescript
interface ModelConfig {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  toolCalling: boolean;
  vision: boolean;
  maxInputTokens?: number;
  maxOutputTokens?: number;
}
```

字段说明：

| 字段 | 含义 |
|---|---|
| `id` | Provider 内的模型 ID |
| `name` | UI 显示名称 |
| `url` | 模型的独立接口地址。留空时继承服务商 API 基础地址 |
| `enabled` | 是否允许调用 |
| `toolCalling` | 配置声明模型支持工具调用 |
| `vision` | 配置声明模型支持图像输入 |
| `maxInputTokens` | 最大输入 Token 数，若已知 |
| `maxOutputTokens` | 最大输出 Token 数，若已知 |

能力字段属于用户配置的元数据，真实能力仍以供应商文档和实际响应为准。

## 5.3 Slot 配置

```typescript
interface SlotTarget {
  providerId: string;
  modelId: string;
}

type SlotConfig = {
  default: SlotTarget | null;
  low: SlotTarget | null;
  medium: SlotTarget | null;
  high: SlotTarget | null;
  xhigh: SlotTarget | null;
};
```

Slot 只保存实际模型的引用，不复制 Provider 或 Model 配置。

## 5.4 完整配置示例

以下是逻辑结构示意。`apiKey` 字段保存 Secret 引用，实际 API Key 不应明文写入可导出的普通配置文件。

```json
{
  "schemaVersion": 1,
  "providers": [
    {
      "id": "deepseek",
      "name": "DeepSeek",
      "vendor": "customendpoint",
      "apiKey": "${secret:deepseek}",
      "apiType": "chat-completions",
      "enabled": true,
      "models": [
        {
          "id": "deepseek-flash",
          "name": "DeepSeek Flash",
          "url": "https://api.deepseek.com",
          "enabled": true,
          "toolCalling": true,
          "vision": false,
          "maxInputTokens": 1048576,
          "maxOutputTokens": 16000
        },
        {
          "id": "deepseek-reasoner",
          "name": "DeepSeek Reasoner",
          "url": "https://api.deepseek.com",
          "enabled": true,
          "toolCalling": true,
          "vision": false,
          "maxInputTokens": 128000,
          "maxOutputTokens": 16000
        }
      ]
    },
    {
      "id": "aliyun",
      "name": "Aliyun Custom Endpoint",
      "vendor": "customendpoint",
      "apiKey": "${secret:aliyun}",
      "apiType": "chat-completions",
      "enabled": true,
      "models": [
        {
          "id": "qwen-flash",
          "name": "Qwen Flash",
          "url": "https://example.com/compatible-mode/v1",
          "enabled": true,
          "toolCalling": true,
          "vision": true,
          "maxInputTokens": 1000000,
          "maxOutputTokens": 16000
        }
      ]
    }
  ],
  "slots": {
    "default": {
      "providerId": "deepseek",
      "modelId": "deepseek-flash"
    },
    "low": {
      "providerId": "aliyun",
      "modelId": "qwen-flash"
    },
    "medium": {
      "providerId": "deepseek",
      "modelId": "deepseek-flash"
    },
    "high": {
      "providerId": "deepseek",
      "modelId": "deepseek-reasoner"
    },
    "xhigh": {
      "providerId": "deepseek",
      "modelId": "deepseek-reasoner"
    }
  }
}
```

## 5.5 配置约束

1. Provider ID 全局唯一。
2. 同一 Provider 内 Model ID 唯一。
3. 不同 Provider 可以使用相同 Model ID。
4. 每个 Slot 引用的 Provider 和 Model 必须存在且启用，否则该 Slot 不可调用。
5. 删除正在被 Slot 引用的模型时，要求用户先修改 Slot 或确认解除引用。
6. 禁用 Provider 后，其下模型不能调用。
7. 禁用 Model 后，该模型不能直接调用，也不能通过 Slot 调用。
8. 修改 Slot 映射不需要修改网页代码。
9. 修改 Provider 的 API Key 不应改变 Provider ID 或 Model ID。

---

# 6. 网页模型选择流程

网页可以完全不提供模型选择 UI，直接使用 `default` 或其他 Slot；也可以调用 `llm.list()` 自己创建模型选择器。

典型流程：

```text
网页初始化
    │
    ▼
调用 llm.list()
    │
    ▼
得到 Provider / Model 目录
    │
    ▼
网页自行渲染模型选择 UI
    │
    ▼
用户选择一个模型
    │
    ▼
网页保存 { providerId, modelId }
    │
    ▼
调用 llm.chat({ model, messages })
```

示例：

```javascript
const providers = await llm.list();

// 网页基于 providers 渲染自己的选择器。
// 用户选择后保存稳定引用：
const selectedModel = {
  providerId: "deepseek",
  modelId: "deepseek-flash"
};

// 之后持续使用该模型：
const result = await llm.chat({
  model: selectedModel,
  messages
});
```

网页保存的只是模型引用，不保存 API Key、URL 或供应商认证信息。

如果用户之后在插件中删除、禁用或重命名模型，原引用可能失效。Runtime 应返回可识别的错误；网页可以重新调用 `llm.list()` 刷新目录。

---

# 7. Provider Adapter

## 7.1 设计职责

Adapter 负责将统一请求转换为具体供应商协议，并将供应商响应转换为统一格式。

当前支持：

- OpenAI Chat Completions 兼容协议。
- Anthropic Messages 协议。
- OpenAI Images 协议（GPT Image）。
- OpenAI Responses 协议。
- Google Gemini GenerateContent 协议。

后续根据实际需要扩展其他协议。

`apiType` 决定使用哪个 Adapter，模型可通过 `model.apiType` 覆盖 Provider 的默认协议。自定义 Endpoint 需要使用对应的兼容协议。

## 7.2 Endpoint 约定

`Model.url` 保存该模型请求使用的 Base URL 或 Endpoint。Adapter 负责根据 `apiType` 组合具体请求路径。

配置 UI 应明确 URL 输入语义，避免用户填写的 URL 已经带有路径、Adapter 又重复拼接路径。

## 7.3 能力声明

`toolCalling`、`vision` 和 Token 上限是模型目录的能力元数据：

- 允许网页据此决定是否展示相应功能。
- 不保证供应商服务当前可用。
- 不保证不同协议的功能细节完全一致。
- Provider 返回不支持或请求失败时，应返回明确错误，不静默伪造能力。

---

# 8. 运行时架构

核心负责配置规范化、模型选择、Origin 授权检查、限流和供应商协议。浏览器宿主负责网页注入、消息桥接、可信 Origin 获取、扩展存储、网络权限和设置页。Chrome 与 Edge 以模块 Service Worker 运行宿主，Safari 以模块后台脚本运行同一宿主。

## 8.1 MAIN World 注入层

在网页 JavaScript 环境中提供 `window.llm` 包装对象：

```javascript
window.llm = {
  chat,
  chatStream,
  list
};
```

MAIN World 只负责暴露网页 API 和封装请求，不保存 API Key，不直接执行带认证的 Provider 请求。

## 8.2 Content Script Bridge

Content Script 负责在网页环境与扩展环境之间转发消息。

需要支持：

- 请求 ID 与响应关联。
- 普通请求和响应。
- 流式事件转发。
- 取消请求。
- 错误序列化与还原。

网页环境中的消息可被同一页面的其他脚本观察或伪造。因此，消息桥本身不能被视为可信身份认证边界。任何运行在已授权 Origin 中的脚本，都应被视为可以调用该站点已获授权的 `window.llm` 能力。

## 8.3 共享核心与宿主

宿主从浏览器消息发送者获取调用 Origin，并把请求交给核心。处理模型请求的顺序如下。

1. 接收请求并检查调用 Origin 是否已授权。
2. 根据模型选择器解析 Slot 或实际模型引用。
3. 读取 Provider、Model 和对应凭据。
4. 检查 Provider/Model 是否启用。
5. 检查请求参数和站点调用限制。
6. 通过宿主检查 Endpoint 的 Host Permission。用户在设置页添加 Endpoint 时授予权限。
7. 调用对应 Adapter 发起请求。
8. 将响应或流事件返回网页。

## 8.4 Model Resolver

解析规则：

| `model` 输入 | 处理方式 |
|---|---|
| 未传入 | 使用 Auto |
| `"default"` 或 `"auto"` | 使用 Auto |
| `"low"` | 解析 `low` Slot |
| `"medium"` | 解析 `medium` Slot |
| `"high"` | 解析 `high` Slot |
| `"xhigh"` | 解析 `xhigh` Slot |
| `{ providerId, modelId }` | 直接查找具体模型 |

指定档位没有可用模型时，按距离查找最近的已配置档位，等距优先较低档。没有可用档位时使用 Auto。Auto 首次使用首个可用模型，其指向的模型移除时由下一个可用模型接替。没有可用模型时返回 `MODEL_SLOT_NOT_CONFIGURED`。直接模型引用不存在时返回 `MODEL_NOT_FOUND`。

## 8.5 Host Permissions

模型请求由扩展后台发起，Provider Endpoint 的网络权限由宿主按需申请。

添加或修改 Endpoint 时，应引导用户授予对应 Host Permission。没有所需权限时，调用返回明确错误，并提示用户到扩展设置授权。

---

# 9. 安全与隐私

## 9.1 API Key 隔离

API Key 只由扩展侧的凭据管理模块读取和使用。

不得将 API Key 暴露给：

- `window.llm`。
- 网页 JavaScript。
- MAIN World 注入脚本。
- Content Script 可访问的消息载荷。
- `llm.list()` 返回值。
- Provider 错误消息或请求日志。

凭据应单独存储，并通过引用与 Provider 配置关联。导出普通配置时只导出 Secret 引用，不导出明文密钥。

浏览器本地扩展存储不应被描述为硬件级密钥保险箱；设计重点是避免密钥进入网页执行环境和普通网页存储。

## 9.2 网站授权

用户可以按 Origin 管理权限：

- 授权当前网站。
- 拒绝当前网站。
- 查看已经授权的网站。
- 撤销网站授权。

授权粒度以 Origin 为基础，协议、主机和端口共同决定 Origin。

需要明确告知用户：授权某个 Origin 后，该 Origin 中运行的页面脚本都可能调用 LLM API。插件无法仅凭网页内的 JavaScript 消息区分“可信应用代码”和“同源第三方脚本”。

## 9.3 调用限制

第一版至少支持：

- 全局每分钟请求数限制。
- 单网站每分钟请求数限制。
- 单次最大输出 Token 限制。
- 请求超时。
- 请求取消。

后续再增加每日预算和用量告警。

## 9.4 数据流说明

Modora 不作为模型请求的云端代理。网页消息经扩展转发后，由浏览器直接向用户配置的 Provider Endpoint 发起请求。

用户提交的 Prompt、上下文和工具定义会发送给所选模型供应商。插件设置页应清楚说明这一点。

---

# 10. 错误处理

`chat()`、`image()`、`generate()` 和 `list()` 返回 Promise。流式方法返回异步可迭代对象。失败时，Promise 拒绝或异步迭代抛出统一的错误对象。

```typescript
interface LLMError extends Error {
  name: "LLMError";
  code: string;
  message: string;
  retryable: boolean;
}
```

第一版错误代码：

| Code | 含义 |
|---|---|
| `RUNTIME_UNAVAILABLE` | 插件运行时不可用 |
| `SITE_NOT_AUTHORIZED` | 当前网站未授权 |
| `HOST_PERMISSION_REQUIRED` | 缺少 Provider Endpoint 的网络权限 |
| `MODEL_NOT_FOUND` | 指定的实际模型不存在 |
| `MODEL_SLOT_NOT_CONFIGURED` | 指定逻辑入口没有绑定模型 |
| `PROVIDER_NOT_CONFIGURED` | Provider 配置无效或不完整 |
| `PROVIDER_DISABLED` | Provider 已禁用 |
| `MODEL_DISABLED` | Model 已禁用 |
| `PROVIDER_AUTH_FAILED` | API Key 认证失败 |
| `RATE_LIMITED` | 请求频率超限 |
| `QUOTA_EXCEEDED` | 使用额度超限 |
| `UNSUPPORTED_FEATURE` | 模型或 Adapter 不支持所请求的功能 |
| `REQUEST_ABORTED` | 请求已取消 |
| `REQUEST_TIMEOUT` | 请求超时 |
| `PROVIDER_ERROR` | Provider 返回错误 |

错误消息应保留足够的诊断上下文，但必须过滤 API Key、认证头和其他 Secret。

---

# 11. 插件设置界面

设置界面分为两个主要区域。

## 11.1 Provider 管理

负责真实模型资源的增删改查。

```text
Providers
│
├── DeepSeek
│   ├── Vendor
│   ├── API Type
│   ├── API Key
│   └── Models
│       ├── DeepSeek Flash
│       └── DeepSeek Reasoner
│
└── Custom Endpoint
    ├── Vendor
    ├── API Type
    ├── API Key
    └── Models
        └── Qwen Flash
```

操作：

- 新增、编辑、删除 Provider。
- 配置 Vendor、API Type 和 API Key。
- 新增、编辑、删除 Model。
- 配置 Model ID、名称、Endpoint 和能力元数据。
- 测试 Provider/Model 连接。

## 11.2 Model Slots 管理

负责把五个固定入口映射到具体模型。

```text
Model Slots

default  [ DeepSeek / DeepSeek Flash  ▼ ]
low      [ Aliyun / Qwen Flash       ▼ ]
medium   [ DeepSeek / DeepSeek Flash ▼ ]
high     [ DeepSeek / Reasoner       ▼ ]
xhigh    [ DeepSeek / Reasoner       ▼ ]
```

下拉列表从已启用的 Provider/Model 中生成。

用户无需在 Slot 设置中再次填写 API Key、Endpoint 或 API Type。

---

# 12. MVP 实施范围

## P0：基础闭环

- Manifest V3 扩展骨架。
- MAIN World 注入 `window.llm`。
- Content Script Bridge。
- 扩展后台与共享请求运行时。
- `llm.chat()`。
- `llm.chatStream()`。
- `llm.list()`。
- Provider 管理。
- Model 管理。
- API Key/Secret 管理。
- 五个 Model Slots。
- Slot 解析和实际模型直连。
- 网站 Origin 授权。
- Endpoint Host Permission 管理。
- 统一错误结构。

## P1：模型能力与可观测性

- Tool Calling。
- Structured Output。
- 请求取消。
- Token 用量统计。
- 模型连接测试。
- 请求记录（默认不记录 Prompt/完整响应，除非用户明确开启）。

## P2：后续扩展

- 图片输入和其他多模态能力。
- 更多 Provider Adapter。
- 每日预算和站点配额。
- 并发控制。
- 请求缓存。
- 更丰富的模型能力元数据。

---

# 13. 项目结构

```text
Modora/
├── src/
│   ├── manifest.json
│   ├── core/
│   │   ├── config.js
│   │   ├── model-resolver.js
│   │   ├── runtime.js
│   │   └── adapters/
│   └── hosts/webextension/
│       ├── background.js
│       ├── bridge.js
│       ├── main-world.js
│       ├── permissions.js
│       ├── storage.js
│       └── options/
├── scripts/package.mjs
├── tests/
└── README.md
```

新增宿主时，通过 `createRuntime` 注入配置读取、凭据读取、Endpoint 网络权限检查和 HTTP 请求。宿主使用自己的存储和权限机制，并根据调用渠道解析可信 Origin。[宿主接入说明](../README.md#接入其他宿主)

---

# 14. 最终设计决策

| 事项 | 决定 |
|---|---|
| 插件名称 | Modora |
| 技术定位 | Browser LLM Runtime |
| 产品形态 | 共享核心 / Manifest V3 浏览器扩展宿主 |
| 网页全局对象 | `window.llm` |
| 公开 API | `chat()`、`chatStream()`、`image()`、`imageStream()`、`generate()`、`generateStream()`、`list()` |
| 不提供的 API | `get()`、`models.list()` 等额外命名空间 |
| Provider 配置 | Provider 数组，每个 Provider 内嵌 Models 数组 |
| Provider 职责 | Vendor、API Key、API Type 等供应商级配置 |
| Model 职责 | Model ID、名称、URL、能力元数据 |
| 模型唯一定位 | `providerId + modelId` |
| 固定逻辑入口 | `default`、`low`、`medium`、`high`、`xhigh` |
| Slot 配置 | 插件内部维护，用户在设置页配置映射 |
| 默认调用 | 省略 `model` 时使用 `default` |
| 具体模型调用 | `{ providerId, modelId }` |
| 模型目录查询 | `llm.list()` |
| 模型选择 UI | 网页自行实现 |
| Agent Harness | 网页自行实现 |
| Tool 执行 | 网页自行实现 |
| API Key | 仅在扩展环境中保存和使用 |
| 后端代理 | 不需要 Modora 自建云端代理 |
| 其他运行环境兼容 | 第一版不考虑 |

---

# 15. 命名说明

**Modora** 由 `Page` 和 `Sidecar` 组成：

- `Page`：表示它服务于浏览器中的网页。
- `Sidecar`：表示它是附着在网页应用旁边的基础能力，不接管网页本身的业务和 Agent 控制权。

这个名字强调的是“给网页附加一个 LLM Runtime”，而不是“替网页实现一个 Agent”。

建议对外名称：

**Modora — Browser LLM Runtime**

中文描述：

**为网页提供统一 LLM API 的浏览器扩展。**

Modora 是当前项目工作名称。正式发布前仍应单独核验 Chrome Web Store 名称、域名和商标可用性。

---

# 16. 一页式使用示例

```javascript
// 1. 获取用户已经配置的模型目录
const providers = await llm.list();

// 2. 网页自行提供模型选择器。
// 用户选择后，网页保存 providerId 和 modelId。
const selectedModel = {
  providerId: "deepseek",
  modelId: "deepseek-flash"
};

// 3. 使用具体模型调用
const result = await llm.chat({
  model: selectedModel,
  messages: [
    { role: "system", content: "你是一个系统建模助手。" },
    { role: "user", content: "帮我分析这个系统。" }
  ]
});

console.log(result.message.content);

// 4. 也可以不指定具体模型，使用插件 default Slot
const defaultResult = await llm.chat({
  messages: [
    { role: "user", content: "总结刚才的分析。" }
  ]
});

// 5. 或者选择插件预设的逻辑入口
const highResult = await llm.chat({
  model: "high",
  messages
});

// 6. 流式调用
const stream = llm.chatStream({
  model: selectedModel,
  messages
});

for await (const chunk of stream) {
  if (chunk.type === "text_delta") {
    console.log(chunk.text);
  }
}
```

---

# 17. 最终原则

1. **Modora 提供模型能力，不提供 Agent 框架。**
2. **Provider/Model 是资源目录，Slot 是逻辑调用入口。**
3. **网页可以查询实际模型目录，但不需要知道插件内部 Slot 映射。**
4. **网页可以保存 `providerId + modelId`，自行决定调用哪个实际模型。**
5. **省略模型参数时，统一使用 `default` Slot。**
6. **API Key 不进入网页 JavaScript 环境。**
7. **网页控制 Agent，插件控制模型访问。**

Modora 的目标，是让开发者只要会编写网页 JavaScript，就能够以极低的基础设施成本构建和验证 AI 应用原型。

### AI Kit 协议核心

AI Kit 可以锁定 Modora 的 Git 提交，在服务端构建中导入 `src/core/invocation-plan.js`、`src/core/extended-chat.js` 与 `src/core/provider-usage.js`。这些模块提供模型能力匹配、厂商负载转换、流式工具调用拼装、原生工具续传与用量观测。调用方提供模型目录、会话消息和传输回调，自己负责业务工具和任务持久化。

`extendedChatVersion` 标识这组调用契约的版本。浏览器、VS Code 和 Ignis 的现有独立入口可继续使用当前核心 API。
