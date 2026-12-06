# Ignis 宿主

Modora 作为 Ignis 0.9.1 服务端插件运行，并自动加载 Obsidian 伴随插件。它不要求安装 Modora 浏览器扩展、不注入 `window.llm`，也不读写笔记。当前支持模型目录、完整文本聊天和实时文本流，不提供 OpenAI 兼容的入站 API。

## 安装

1. 在 Modora 仓库运行 `npm run package -- ignis`。把输出目录 `dist/modora-ignis/` 只读挂载至 Ignis 容器里的 `/app/apps/ignis-server/server/plugins/modora`。建议先在隔离的 Ignis 实例测试，不覆盖整个插件目录。
2. 在 Ignis 数据目录下创建 `plugins/modora/config.json` 和 `plugins/modora/secrets.json`。默认容器路径为 `/app/data/plugins/modora/`。`config.json` 保存 Provider、Model 和 Slot，供应商只通过 `secretId` 引用密钥：

   ```json
   {
     "schemaVersion": 2,
     "providers": [
       {
         "id": "main",
         "name": "我的模型服务",
         "url": "https://api.example.com/v1",
         "apiType": "chat-completions",
         "secretId": "main-key",
         "models": [{ "id": "model-a" }, { "id": "model-b" }]
       }
     ],
     "slots": { "default": { "providerId": "main", "modelId": "model-a" } }
   }
   ```

3. 在 `secrets.json` 填写密钥数组。每个 `id` 必须唯一；启用的供应商引用的 `secretId` 必须存在。不要把密钥文件放进笔记库或提交到 Git；文件只对管理员和 Ignis 进程开放读取权限。供应商 URL 只允许 HTTPS，不含认证信息、查询参数或片段；协议为 `chat-completions` 或 `anthropic-messages`。

   ```json
   [{ "id": "main-key", "sk": "your-api-key" }]
   ```

4. 启动或重启 Ignis，从对应库的「设置 → Ignis → Core plugins」启用 `Modora`。两份文件在插件加载时读取，不做热更新；修改后重启 Ignis。公网访问须经 HTTPS 和反向代理鉴权，不得公开直连 Ignis 端口。

从旧版升级时，把原供应商 Key 移到 `secrets.json`，在对应 Provider 填写 `secretId`，把 `schemaVersion` 改为 `2`，删除配置中的 `providerKeyEnvs` 和 `vaultTokenEnvs`。新版不读取原密钥环境变量和笔记库令牌，可在切换完成后移除旧部署中的注入。

## 从 Obsidian 插件调用

在消费方插件中通过 Workspace 事件取得同一个 `llm` 对象，不需要输入笔记库令牌。该事件同步返回；如果没有对象，提示用户启用 Modora，或在下次实际调用时重新获取。

```js
let llm;
this.app.workspace.trigger("modora:llm", (api) => { llm = api; });
if (!llm) throw new Error("Modora 未启用");

const options = { model: "default", messages: [{ role: "user", content: "你好" }] };
const models = await llm.list();
const reply = await llm.chat(options);
for await (const chunk of llm.stream(options)) {
  if (chunk.type === "text_delta") console.log(chunk.text);
}
```

`chat()` 和 `stream()` 可传 `AbortSignal`；流的最后一段是 `{ type: "done", response }`。任何同一 Workspace 中的插件都能请求该对象；所有启用的笔记库共用同一个模型目录。

## 直接调用 HTTP

| 请求 | 用途 |
| --- | --- |
| `GET /api/ext/modora/models` | 查看已启用的 Provider / Model 目录，不返回 URL、凭据或 Slot 映射 |
| `POST /api/ext/modora/chat` | 文本聊天，返回统一的 Modora 响应 |
| `POST /api/ext/modora/stream` | 同样的请求体，通过 SSE 返回增量 |

接口不做笔记库鉴权。允许同源网页和直连客户端调用，由本机端口和反向代理控制服务的访问范围。

```js
const res = await fetch("/api/ext/modora/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ model: "default", messages: [{ role: "user", content: "你好" }] })
});
const result = await res.json();
if (!res.ok) throw new Error(result.error?.code || `HTTP ${res.status}`);
console.log(result.message.content);
```

`model` 也接受 `{ providerId, modelId }`，省略时使用默认模型。请求上限为 64 条文本消息、合计 32 KiB 文本、2048 输出 Token。共享运行时限流为全局每分钟 30 次（进程内计数）。消息会发送到所选模型的供应商；宿主不记录请求中的消息，也不会把上游报错原文返回给客户端。
