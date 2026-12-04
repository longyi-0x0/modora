# Modora — Browser LLM Runtime

Modora 为用户授权的网页提供统一的 `window.llm` API。网页负责 Agent 与业务，共享核心负责模型路由和调用，浏览器宿主负责凭据、权限和网页通信。

## 目录结构

```text
modora/
├── src/
│   ├── core/            # 不依赖浏览器扩展 API 的 JavaScript 模块
│   ├── hosts/webextension/  # 浏览器后台、网页桥接、扩展存储、权限和设置页
│   ├── hosts/vscode/    # VS Code 内置浏览器桥接、密钥存储和命令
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

实验宿主支持 VS Code 桌面版 1.139.1，使用 `browser` 实验 API。网页使用相同的 `window.llm`，支持 `http://` 和 `https://` 顶层网页。安装包通过 `contributes.chatSkills` 向 VS Code Chat 提供 `modora-usage` Skill。打包 VSIX 需要 Node.js 22 或以上版本。

```bash
npm run package -- vscode
```

1. 在 VS Code 的扩展视图中选择 **Install from VSIX…**，安装 `dist/modora-vscode.vsix`。
2. 完全退出 VS Code，然后运行 `code --enable-proposed-api=longyi-0x0.modora-vscode` 启动。使用 Insiders 时，将 `code` 换成 `code-insiders`。
3. 在命令面板运行 `Modora: 配置模型`，填写接口协议、API 基础地址、API Key 和模型 ID。首个可用模型自动分配给 Auto，其他档位可用 `Modora: 分配模型档位` 设置。
4. 运行 `Modora: 授权网站`，填写网页地址确认 Origin，再用 `Modora: 打开内置浏览器` 进入网页。`Modora: 撤销网站授权` 可取消访问。插件也会连接 VS Code 中已开的内置浏览器标签页。

测试聊天示例时，先用本地 HTTP 服务器提供 `examples/basic-chat.html`，再在内置浏览器打开对应的 `http://localhost` 地址。API Key 和配置保存在 VS Code 的密钥存储中。

## 接入其他宿主

从 [`src/core/runtime.js`](./src/core/runtime.js) 导入 `createRuntime`，提供 `readConfig`、`readCredentials`、`ensureEndpointAccess` 和兼容 Fetch API 的 `fetch`。宿主从可信的调用上下文获取 Origin，再调用 `runtime.handleRequest({ type, options }, origin)`。核心使用配置中的 Origin 授权列表，并在调用供应商之前检查 Endpoint 网络权限。兼容 WebExtensions API 的浏览器可复用现有宿主，再按平台定义扩展清单和后台入口。

## 发布

推送形如 `v0.1.0` 的 tag 会触发 [`.github/workflows/release.yml`](./.github/workflows/release.yml)：

1. 运行测试
2. 生成 Chrome、Edge 和 Safari 的扩展资源
3. 创建 GitHub Release，附带 `modora-vX.Y.Z.zip`、`modora-edge-vX.Y.Z.zip` 和 `modora-safari-vX.Y.Z.zip`

## 设计书

API 与运行时见 [`docs/modora.md`](./docs/modora.md)，设置和授权交互见 [设置设计](./design/modora-settings-design.md)。
