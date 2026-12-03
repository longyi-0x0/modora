# Modora Examples

这些示例演示网页如何通过 `window.llm` 使用 Modora，不包含 API Key，也不依赖后端代理。

## 使用前

1. 安装扩展：加载仓库中的 `src`，或先 `npm run package` 再加载 `dist/modora`。
2. 在扩展设置中配置 Provider、Model、Slot。
3. 授权示例页 Origin。推荐用本地 HTTP 打开，不要依赖 `file://`。

```bash
npx --yes serve examples
```

打开 `http://localhost:3000/basic-chat.html`（端口以终端输出为准），并把该 Origin 加入 Modora 网站授权。

## 示例

| 文件 | 说明 |
|---|---|
| [`basic-chat.html`](./basic-chat.html) | 单文件：列出模型、`chat()` 与 `stream()` |

## AI 集成

给 Agent / Cursor 使用的说明见 [`skills/modora-usage/SKILL.md`](../skills/modora-usage/SKILL.md)。
