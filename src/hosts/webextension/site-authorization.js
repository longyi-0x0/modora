import { runtimeError } from "../../core/model-resolver.js";
import { extensionApi } from "./api.js";
import { fileAccessAllowed } from "./permissions.js";
import { FILE_SCOPE, siteScope } from "./site-scope.js";
import { readSettings, updateSettings } from "./storage.js";

const sessionKey = "modora.siteSession";
const pending = new Map();
const pendingByTab = new Map();
const contexts = new Map();
const grants = new Map();
const denials = new Map();
const session = extensionApi.storage.session;
const ready = Promise.resolve(session?.get(sessionKey)).then((stored) => {
  const saved = stored?.[sessionKey];
  for (const [tabId, scope] of saved?.grants || []) grants.set(tabId, scope);
  for (const [tabId, documentKey] of saved?.denials || []) denials.set(tabId, documentKey);
}).catch(() => {});
let sessionWrites = ready;

function persistSession() {
  const value = { grants: Array.from(grants), denials: Array.from(denials) };
  sessionWrites = sessionWrites.catch(() => {}).then(() => session?.set({ [sessionKey]: value }));
  return sessionWrites.catch(() => {});
}

export function registerPage(sender, documentKey) {
  const scope = siteScope(sender.url);
  const tabId = sender.tab?.id;
  if (!scope || !Number.isInteger(tabId) || sender.frameId !== 0 ||
      (sender.documentLifecycle && sender.documentLifecycle !== "active") ||
      (scope !== FILE_SCOPE && sender.origin && siteScope(sender.origin) !== scope)) return null;
  const current = contexts.get(tabId) || new Set();
  const context = { scope, tabId, documentId: sender.documentId, documentKey, current: true };
  current.add(context);
  contexts.set(tabId, current);
  return context;
}

export function releasePage(context) {
  context.current = false;
  const current = contexts.get(context.tabId);
  current?.delete(context);
  if (current?.size === 0) contexts.delete(context.tabId);
  const request = pendingByTab.get(context.tabId);
  if (request?.context === context) finish(request, authError("发起调用的页面已离开。"));
}

export function isSiteAuthorized(config, scope, context) {
  return context?.current && context.scope === scope &&
    (config.authorizedOrigins.includes(scope) || grants.get(context.tabId) === scope);
}

export async function authorizePage(context) {
  await ready;
  const { config } = await readSettings();
  if (!context?.current) throw authError("发起调用的页面已离开。");
  if (isSiteAuthorized(config, context.scope, context)) return;
  const { tabId, scope, documentKey } = context;
  if (denials.get(tabId) === documentKey) throw authError("当前页面已拒绝授权。可从 Modora 工具栏菜单重新授权。");
  const previous = pendingByTab.get(tabId);
  if (previous?.context.documentKey === documentKey && previous.scope === scope) return previous.decision;
  if (previous) finish(previous, authError("发起调用的页面已离开。"));

  const token = crypto.randomUUID();
  const request = { token, tabId, scope, context };
  request.decision = new Promise((resolve, reject) => Object.assign(request, { resolve, reject }));
  request.timer = setTimeout(() => finish(request, authError("等待授权超时。可从 Modora 工具栏菜单授权后重试。")), 45000);
  pending.set(token, request);
  pendingByTab.set(tabId, request);
  setBadge(tabId, "!");
  openAuthorizationWindow(request);
  return request.decision;
}

async function openAuthorizationWindow(request) {
  try {
    const window = await extensionApi.windows.create({
      url: extensionApi.runtime.getURL(`hosts/webextension/authorization/index.html?request=${request.token}`),
      type: "popup", width: 360, height: 370, focused: true
    });
    if (!Number.isInteger(window?.id)) return;
    if (pending.has(request.token)) request.windowId = window.id;
    else closeWindow(window.id);
  } catch {}
}

function finish(request, error) {
  if (!pending.delete(request.token)) return;
  pendingByTab.delete(request.tabId);
  clearTimeout(request.timer);
  setBadge(request.tabId, "");
  if (request.windowId !== undefined) closeWindow(request.windowId);
  if (error) request.reject(error);
  else request.resolve();
}

function setBadge(tabId, text) {
  extensionApi.action?.setBadgeText({ tabId, text })?.catch(() => {});
}

function closeWindow(windowId) {
  extensionApi.windows.remove(windowId)?.catch(() => {});
}

export function observeSiteNavigation() {
  extensionApi.webNavigation.onCommitted.addListener(({ tabId, frameId, url, documentId }) => {
    if (frameId !== 0) return;
    for (const context of contexts.get(tabId) || []) {
      if (!documentId || context.documentId !== documentId) releasePage(context);
    }
    ready.then(() => {
      if (grants.has(tabId) && grants.get(tabId) !== siteScope(url)) {
        grants.delete(tabId);
        return persistSession();
      }
    });
  });
  extensionApi.tabs.onRemoved.addListener((tabId) => {
    for (const context of contexts.get(tabId) || []) releasePage(context);
    ready.then(() => {
      const hadGrant = grants.delete(tabId);
      const hadDenial = denials.delete(tabId);
      if (hadGrant || hadDenial) return persistSession();
    });
  });
  extensionApi.windows?.onRemoved.addListener((windowId) => {
    for (const request of pending.values()) {
      if (request.windowId === windowId && !request.deciding) {
        finish(request, authError("授权窗口已关闭，本次调用已取消。"));
      }
    }
  });
}

async function tabScope(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const frame = await extensionApi.webNavigation.getFrame({ tabId, frameId: 0 });
    return siteScope(frame?.url);
  } catch { return null; }
}

export async function siteMessage(data) {
  await ready;
  if (data.action === "add" || data.action === "remove") {
    const scope = siteScope(data.scope);
    if (!scope) throw authError("请输入 HTTP、HTTPS 网站地址或 file://。");
    return updateSettings((config) => {
      const listed = config.authorizedOrigins.includes(scope);
      if (data.action === "add") {
        if (listed) throw authError("此来源已有长期授权。");
        config.authorizedOrigins.push(scope);
      } else {
        config.authorizedOrigins = config.authorizedOrigins.filter((origin) => origin !== scope);
      }
    });
  }

  const request = data.token ? pending.get(data.token) : pendingByTab.get(data.tabId);
  const tabId = request?.tabId ?? data.tabId;
  const currentScope = await tabScope(tabId);
  const scope = request?.scope ?? currentScope;
  const matching = scope && scope === currentScope && (!data.token || request?.context.current);
  if (data.action === "status") {
    if (!matching) return null;
    const { config } = await readSettings();
    const grant = config.authorizedOrigins.includes(scope) ? "always" : grants.get(tabId) === scope ? "tab" : null;
    return { scope, grant, pending: Boolean(request), fileAccess: scope !== FILE_SCOPE || await fileAccessAllowed() };
  }
  if (!matching || data.scope !== scope) throw authError("页面已变更或授权请求已结束。");
  if (data.action === "revoke") {
    await updateSettings((config) => {
      config.authorizedOrigins = config.authorizedOrigins.filter((origin) => origin !== scope);
    });
    grants.delete(tabId);
    return persistSession();
  }
  if (data.action === "deny") {
    const documentKey = request?.context.documentKey || contexts.get(tabId)?.values().next().value?.documentKey;
    if (documentKey) denials.set(tabId, documentKey);
    if (request) finish(request, authError("已拒绝授权，本次调用已结束。"));
    return persistSession();
  }
  if (data.action !== "allow") throw authError("无法识别该网站授权操作。");
  if (scope === FILE_SCOPE && !(await fileAccessAllowed())) throw authError("请先在浏览器扩展详情中开启「允许访问文件网址」。");
  if (request && (!pending.has(request.token) || request.deciding)) throw authError("此授权请求已结束。");
  if (request) request.deciding = true;
  try {
    if (data.duration === "always") {
      await updateSettings((config) => {
        if (request && !pending.has(request.token)) throw authError("页面已变更或授权请求已结束。");
        if (!config.authorizedOrigins.includes(scope)) config.authorizedOrigins.push(scope);
      });
    } else {
      grants.set(tabId, scope);
    }
    denials.delete(tabId);
    if (request) finish(request);
    await persistSession();
  } catch (error) {
    if (request) request.deciding = false;
    throw error;
  }
}

function authError(message) {
  return runtimeError("SITE_NOT_AUTHORIZED", message);
}
