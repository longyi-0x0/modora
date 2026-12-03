# Modora — Browser LLM Runtime

Chrome Manifest V3 扩展：为用户授权的网页提供统一的 `window.llm` API。网页负责 Agent 与业务；扩展负责模型资源、凭据、路由和调用。

## 能力

- `llm.chat(options)` — 完整响应
- `llm.stream(options)` — 异步可迭代流
- `llm.list()` — 已启用 Provider/Model 目录（不含密钥、Endpoint、Slot 映射）
- OpenAI Chat Completions 兼容协议 + Anthropic Messages
- Provider / Model / 五个 Slot / Origin 授权 / Endpoint Host Permission

## 本地开发

```bash
npm test
npm run package
```

在 Chrome 打开 `chrome://extensions` → 开发者模式 →「加载已解压的扩展程序」→ 选择 `dist/modora`。

然后在扩展设置页：

1. 添加 Provider 与 API Key
2. 添加 Model（会请求 Endpoint Host Permission）
3. 配置 `default / low / medium / high / xhigh`
4. 授权目标网页 Origin

网页侧用法见 [`skills/modora-usage/SKILL.md`](./skills/modora-usage/SKILL.md)。

## 发布

推送形如 `v0.1.0` 的 tag 会触发 [`.github/workflows/release.yml`](./.github/workflows/release.yml)：

1. 运行测试
2. 打包扩展
3. 创建 GitHub Release，并附带 `modora-vX.Y.Z.zip`

也可在 Actions 中手动 `workflow_dispatch`。

## 设计书

完整设计见 [`docs/modora.md`](./docs/modora.md)。
