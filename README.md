# Modora — Browser LLM Runtime

Modora 为用户授权的网页提供统一的 `window.llm` API。网页负责 Agent 与业务，共享核心负责模型路由和调用，浏览器宿主负责凭据、权限和网页通信。

## 目录结构

```text
modora/
├── src/
│   ├── core/            # 不依赖浏览器扩展 API 的 JavaScript 模块
│   ├── hosts/webextension/  # 浏览器后台、网页桥接、扩展存储、权限和设置页
│   ├── hosts/vscode/    # VS Code 内置浏览器桥接和模型 API
│   ├── hosts/ignis/     # Ignis 服务端模型目录和聊天接口
│   └── manifest.json    # Chrome / Edge 扩展清单
├── examples/            # 网页侧调用示例
├── skills/              # 给 AI 的使用说明
├── docs/                # 设计书
├── scripts/             # 打包脚本
└── tests/
```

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

打包默认生成三个目录及对应的 ZIP。也可以用 `npm run package -- safari` 单独打包 Safari，将参数换成 `chrome` 或 `edge` 可打包对应浏览器。

| 浏览器 | 扩展目录 | 安装方式 |
| --- | --- | --- |
| Chrome | `dist/modora` | 在 `chrome://extensions` 打开开发者模式，加载已解压的扩展程序。开发时也可直接加载 `src`。 |
| Edge | `dist/modora-edge` | 在 `edge://extensions` 打开开发人员模式，加载解压缩的扩展。 |
| Safari 18+ | `dist/modora-safari` | 在 macOS 上将扩展资源打包成 Xcode 项目。 |

在装有 Xcode 的 Mac 上生成 Safari 项目，然后在 Xcode 中运行生成的宿主应用：

```bash
xcrun safari-web-extension-packager dist/modora-safari
```

在 Safari 设置中启用扩展，并允许扩展访问目标网站。Apple 的文档说明了如何在 Safari 中运行本地开发的扩展。[在 Safari 中运行扩展](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)

Safari 按协议和主机名授予 Endpoint 网络权限。Modora 仍按配置中的完整 URL（包括端口）请求模型。

然后在扩展设置页：

1. 在模型库添加服务商，填写 API 基础地址和 API Key，并允许扩展访问该地址。
2. 检测并勾选模型、开启自动更新，或保存服务商后手动添加模型。
3. 在 Modora 标签分配 Auto 和四个档位。网页也可继续用 `default` 调用 Auto 模型。
4. 网页首次调用时选择授权有效期。长期授权可在「网站授权」中预先添加或撤销。

网页示例见 [`examples/basic-chat.html`](./examples/basic-chat.html)，AI 用法见 [`skills/modora-usage/SKILL.md`](./skills/modora-usage/SKILL.md)。

## VS Code 内置浏览器

实验宿主支持 VS Code 桌面版 1.139.1，使用 `browser` 实验 API。`http://`、`https://` 和 `file:///` 顶层网页使用相同的 `window.llm`。安装包通过 `contributes.chatSkills` 向 VS Code Chat 提供 `modora-usage` Skill。打包 VSIX 需要 Node.js 22 或以上版本。

```bash
npm run package -- vscode
```

1. 在 VS Code 的扩展视图中选择 **Install from VSIX…**，安装 `dist/modora-vscode.vsix`。
2. 在命令面板运行 **Preferences: Configure Runtime Arguments**，打开 `argv.json`。在最外层 JSON 对象中加入以下设置。若已有 `enable-proposed-api` 数组，将 `longyi-0x0.modora-vscode` 追加到现有数组中。

   ```jsonc
   "enable-proposed-api": ["longyi-0x0.modora-vscode"]
   ```

   这是一条对象属性，和相邻属性之间用逗号分隔。保存后完全退出并重新打开 VS Code。以后可以从原来的入口启动，VS Code 会在每次启动时读取该设置。临时启用也可以在完全退出后运行 `code --enable-proposed-api=longyi-0x0.modora-vscode`，Insiders 使用 `code-insiders`。

3. 用 `Modora: 打开内置浏览器` 打开目标页面。所有支持的顶层页面默认可调用 `window.llm`，插件也会连接已打开的内置浏览器标签页。

测试聊天示例时，可直接打开 `examples/basic-chat.html` 对应的 `file:///` 地址。模型目录、账户权限和额度来自 VS Code。首次调用受保护的模型时，VS Code 可能要求确认插件访问。

`llm.list()` 返回 VS Code 提供给插件的模型。省略模型或使用 Modora 档位时，优先使用目录中的 Auto 模型，其次使用第一个可用模型。有工具定义时优先使用支持工具调用的模型。网页可用 `{ providerId, modelId }` 指定目录里的模型。

VS Code 模型支持文本和工具调用。稳定 API 将 system 指令作为用户消息传入，模型控制采样参数、输出长度和格式，响应省略 Token 用量。

### 本地 Codex CLI

1. 安装并登录 Codex CLI。当前文本模式验证的版本是 `0.173.0-alpha.4.1`。Modora 自动搜索 VS Code 的 `PATH`。找不到时，从命令面板运行 `Modora: 选择 Codex 可执行文件`。
2. 在内置浏览器打开目标网页，运行 `Modora: 允许当前网页使用 Codex CLI` 并确认。HTTP(S) 按来源授权，`file:` 按具体文件授权。可以随时运行 `Modora: 撤销网页的 Codex CLI 权限`。
3. 在网页刷新模型列表并选择 **Codex（默认模型）**。网页也可以显式使用 `{ providerId: "codex-cli", modelId: "default" }`。在 VS Code 用户设置的 `modora.codex.models` 中可以添加其他模型 ID。

`Modora: 测试 Codex CLI 连接` 会发送一条测试请求。Modora 复用 Codex 的登录状态和连接设置，在独立的临时目录发起文本请求。`default` 使用 Codex 配置的默认模型。`llm.stream()` 在 CLI 完成后返回文本和 `done`。

## Ignis 服务端

用 `npm run package -- ignis` 构建服务端插件和 Obsidian 伴随插件。伴随插件为其他 Obsidian 插件提供共享的 `llm` 对象，支持 `list()`、`chat()` 和实时 `stream()`。部署、鉴权和调用示例见 [Ignis 宿主说明](./docs/ignis.md)。

## 接入其他宿主

从 [`src/core/runtime.js`](./src/core/runtime.js) 导入 `createRuntime`，提供 `readConfig`、`readCredentials`、`ensureEndpointAccess` 和兼容 Fetch API 的 `fetch`。宿主从可信的调用上下文获取 Origin，再调用 `runtime.handleRequest({ type, options }, origin)`。核心使用配置中的 Origin 授权列表，并在调用供应商之前检查 Endpoint 网络权限。兼容 WebExtensions API 的浏览器可复用现有宿主，再按平台定义扩展清单和后台入口。

## 发布

推送形如 `v0.1.0` 的 tag 会触发 [`.github/workflows/release.yml`](./.github/workflows/release.yml)：

1. 运行测试
2. 生成 Chrome、Edge 和 Safari 的扩展资源
3. 创建 GitHub Release，附带 `modora-vX.Y.Z.zip`、`modora-edge-vX.Y.Z.zip` 和 `modora-safari-vX.Y.Z.zip`

## 设计书

API 与运行时见 [`docs/modora.md`](./docs/modora.md)，设置和授权交互见 [设置设计](./design/modora-settings-design.md)。
