import { runtimeError } from "../../core/model-resolver.js";
import { createRuntime } from "../../core/runtime.js";
import { extensionApi } from "./api.js";
import { ensureEndpointAccess } from "./permissions.js";
import { onRefreshAlarm, settingsMessage, syncRefreshAlarms } from "./settings.js";
import {
  authorizePage, isSiteAuthorized, observeSiteNavigation, registerPage, releasePage, siteMessage
} from "./site-authorization.js";
import { readSettings, updateSettings } from "./storage.js";

const runtime = createRuntime({
  readSettings, ensureEndpointAccess, isAuthorized: isSiteAuthorized,
  fetch: (url, options) => globalThis.fetch(url, options)
});

observeSiteNavigation();
extensionApi.alarms.onAlarm.addListener(onRefreshAlarm);
extensionApi.runtime.onInstalled.addListener(() => {
  updateSettings(() => {}).then(syncRefreshAlarms).catch(console.error);
});
extensionApi.runtime.onStartup.addListener(() => syncRefreshAlarms().catch(console.error));

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handle = { "modora-settings": settingsMessage, "modora-sites": siteMessage }[message?.source];
  if (typeof handle !== "function" || !sender.url?.startsWith(extensionApi.runtime.getURL("/"))) return false;
  reply(() => handle(message), sendResponse);
  return true;
});

extensionApi.runtime.onConnect.addListener((port) => {
  if (port.name !== "modora-page") return;
  let context;
  const streams = new Map();
  port.onDisconnect.addListener(() => {
    for (const controller of streams.values()) controller.abort();
    streams.clear();
    if (context) releasePage(context);
  });
  port.onMessage.addListener((message) => {
    if (message.type === "cancel") {
      streams.get(message.requestId)?.abort();
      return;
    }
    if (!["list", "chat", "chatStream", "image", "imageStream", "generate", "generateStream"].includes(message.type)) return;
    if (streams.has(message.requestId)) return;
    const streaming = message.type.endsWith("Stream");
    const controller = streaming ? new AbortController() : null;
    if (controller) streams.set(message.requestId, controller);
    context ??= registerPage(port.sender, message.documentKey);
    reply(async () => {
      if (!context) throw runtimeError("SITE_NOT_AUTHORIZED", "此页面无法使用 Modora。");
      await authorizePage(context);
      if (controller) {
        controller.signal.throwIfAborted();
        return runtime.handleRequest(message, context.scope, {
          ...context, signal: controller.signal,
          onChunk(chunk) {
            controller.signal.throwIfAborted();
            if (!context.current) throw runtimeError("SITE_NOT_AUTHORIZED", "此页面已关闭。");
            port.postMessage({ requestId: message.requestId, chunk });
          }
        });
      }
      return runtime.handleRequest(message, context.scope, context);
    }, (result) => {
      if (controller) streams.delete(message.requestId);
      try { port.postMessage({ ...result, requestId: message.requestId }); } catch {}
    });
  });
});

function reply(handle, deliver) {
  Promise.resolve().then(handle).then(
    (response) => deliver({ ok: true, response }),
    (error) => deliver({
      ok: false,
      error: {
        name: "LLMError", code: error.code || "RUNTIME_UNAVAILABLE",
        message: String(error.message || "运行时错误").replace(/Bearer\s+\S+/gi, "[redacted]"),
        retryable: Boolean(error.retryable)
      }
    })
  );
}
