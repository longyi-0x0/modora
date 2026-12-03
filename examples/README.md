# Modora Examples

这些示例演示网页如何通过 `window.llm` 使用 Modora，不包含 API Key，也不依赖后端代理。

## 使用前

1. 安装扩展：`npm run package`，然后在 Chrome 加载 `dist/modora`（或直接加载 `src`）。
2. 在扩展设置中配置 Provider、Model、Slot。
3. 授权示例页 Origin。本地文件可用本地静态服务器；`file://` 是否可用取决于浏览器策略，推荐用本地 HTTP。

```bash
# 任选一种静态服务
npx --yes serve examples/basic-chat
```

然后把服务地址（例如 `http://localhost:3000`）加入 Modora 的网站授权列表。

## 示例

| 目录 | 说明 |
|---|---|
| [`basic-chat`](./basic-chat) | 列出模型、`chat()` 与 `stream()` 最小闭环 |

## AI 集成

给 Agent / Cursor 使用的说明见仓库根目录 [`skills/modora-usage/SKILL.md`](../skills/modora-usage/SKILL.md)。
