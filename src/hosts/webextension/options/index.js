import { availableModels, repairAssignments, sameTarget } from "../../../core/model-resolver.js";
import { endpointUrl, isAnthropic } from "../../../core/provider-connection.js";
import { GEMINI } from "../../../core/protocols.js";
import { extensionApi } from "../api.js";
import { sendExtensionMessage } from "../extension-client.js";
import { fileAccessAllowed, requestEndpointAccess } from "../permissions.js";
import { FILE_SCOPE, siteScope } from "../site-scope.js";
import { CONFIG_KEY } from "../storage.js";
import {
  assignments, button, escapeHtml, modelForm, originForm, providerForm, providerPanel, sitePage, tabs, TIERS
} from "./views.js";

const main = document.querySelector("main");
const dialog = document.querySelector("dialog");
const notice = document.querySelector(".feedback");
const settings = (action, data) => sendExtensionMessage("modora-settings", action, data);
const sites = (action, data) => sendExtensionMessage("modora-sites", action, data);
const refreshing = new Set();
const activeProvider = () => config.providers.find(({ id }) => id === activeTab);
const siteView = () => location.hash === "#sites";

let config;
let keyProviders = new Set();
let fileAccess = true;
let activeTab = "";
let lastProviderId = "";
let search = "";
let selected = null;
let toastTimer;
let dialogState;
let returnFocus;
let loadVersion = 0;

function toast(message, error = false) {
  clearTimeout(toastTimer);
  const icon = notice.firstElementChild;
  icon.textContent = error ? "!" : "✓";
  notice.querySelector("[data-message]").textContent = message;
  notice.classList.add("visible");
  toastTimer = setTimeout(() => {
    notice.classList.remove("visible");
    notice.querySelector("[data-message]").textContent = "";
  }, 3000);
}

async function load() {
  const version = ++loadVersion;
  const [{ config: current, configuredKeys }, allowed] = await Promise.all([
    settings("get"), Promise.resolve(fileAccessAllowed()).catch(() => true)
  ]);
  if (version !== loadVersion) return;
  config = current;
  keyProviders = new Set(configuredKeys);
  fileAccess = allowed;
  if (activeTab && !activeProvider()) {
    activeTab = "";
    selected = null;
    search = "";
  }
  if (selected && (activeProvider()?.autoRefresh || !activeProvider()?.models.length)) selected = null;
  main.removeAttribute("aria-busy");
  render();
}

function report(error) {
  toast(error.message, true);
}

function visibleModels(provider) {
  const query = search.trim().toLowerCase();
  return provider.models.filter(({ id, name }) => id.toLowerCase().includes(query) || name.toLowerCase().includes(query));
}

function render() {
  if (!config) return;
  for (const item of document.querySelectorAll(".nav button")) {
    if ((item.dataset.action === "sites") === siteView()) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  if (siteView()) {
    main.innerHTML = sitePage(config, fileAccess);
    return;
  }

  const oldScroll = main.querySelector(".tabs")?.scrollLeft ?? 0;
  const focused = main.contains(document.activeElement) ? document.activeElement : null;
  const focusedData = focused ? Object.entries(focused.dataset) : [];
  const searchFocus = focused?.name === "library-search";
  const caret = searchFocus ? [focused.selectionStart, focused.selectionEnd] : null;
  const provider = activeProvider();
  const tabIndex = provider ? config.providers.indexOf(provider) + 1 : 0;
  const panel = provider
    ? providerPanel(config, provider, visibleModels(provider), search, selected, refreshing.has(provider.id))
    : assignments(config);
  main.innerHTML = `${tabs(config, activeTab)}<section role="tabpanel" id="model-panel" aria-labelledby="tab-${tabIndex}">${panel}</section>`;
  main.querySelector(".tabs").scrollLeft = oldScroll;
  if (selected) syncSelection();
  if (searchFocus) {
    const field = main.querySelector("[name=library-search]");
    field?.focus({ preventScroll: true });
    if (caret[0] !== null) field?.setSelectionRange(...caret);
  } else if (focusedData.length) {
    const matches = [...main.querySelectorAll("button, select, input")].find((element) =>
      focusedData.every(([key, value]) => element.dataset[key] === value));
    matches?.focus({ preventScroll: true });
  }
}

function selectTab(id, focus = false) {
  if (activeTab !== id) {
    activeTab = id;
    selected = null;
    search = "";
  }
  render();
  if (siteView()) return;
  const tab = main.querySelector("[aria-selected=true]");
  const strip = tab.parentElement;
  const left = tab.getBoundingClientRect().left - strip.getBoundingClientRect().left;
  if (left < 0) strip.scrollLeft += left;
  if (left + tab.offsetWidth > strip.clientWidth) strip.scrollLeft += left + tab.offsetWidth - strip.clientWidth;
  if (focus) tab.focus({ preventScroll: true });
}

function removalImpact(providerId, ids) {
  const copy = structuredClone(config);
  if (ids) {
    const provider = copy.providers.find(({ id }) => id === providerId);
    provider.models = provider.models.filter(({ id }) => !ids.has(id));
  } else {
    copy.providers = copy.providers.filter(({ id }) => id !== providerId);
  }
  repairAssignments(copy);
  const impact = [];
  if (config.slots.default && !sameTarget(config.slots.default, copy.slots.default)) {
    const next = availableModels(copy).find(({ target }) => sameTarget(target, copy.slots.default));
    impact.push(next ? `Auto 将切换到 ${next.model.name}` : "Auto 将清空");
  }
  const clearedTiers = TIERS.filter(([tier]) => config.slots[tier] && !copy.slots[tier]).map(([, label]) => `${label}档`);
  if (clearedTiers.length) impact.push(`${clearedTiers.join("、")}将改用自动匹配`);
  return impact;
}

function syncSelection() {
  const picks = [...main.querySelectorAll("[data-pick]")];
  const visible = new Set(picks.map((pick) => pick.dataset.pick));
  for (const id of selected) if (!visible.has(id)) selected.delete(id);
  for (const pick of picks) pick.checked = selected.has(pick.dataset.pick);
  const selectAll = main.querySelector("[data-pick-all]");
  if (selectAll) {
    selectAll.checked = selected.size > 0 && selected.size === picks.length;
    selectAll.indeterminate = selected.size > 0 && selected.size < picks.length;
  }
  const remove = main.querySelector('[data-action="delete-selected"]');
  remove.disabled = selected.size === 0;
  remove.textContent = selected.size ? `删除选中（${selected.size}）` : "删除选中";
  main.querySelector("[data-delete-impact]").textContent = selected.size ? removalImpact(activeTab, selected).join(" · ") : "";
}

function endSelection() {
  selected = null;
  render();
  main.querySelector('[data-action="select-models"], [data-action="add"]')?.focus({ preventScroll: true });
}

function openDialog(title, content, details = {}) {
  if (!dialog.open) returnFocus = document.activeElement;
  dialogState = { catalog: null, checked: new Set(), ...details };
  dialog.innerHTML = `<div class="between"><h2 id="dialog-title">${escapeHtml(title)}</h2>
    ${button("×", "close", "close", 'aria-label="关闭"')}</div>${content}`;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector("[autofocus], input:not([type=checkbox], [readonly]), select, .actions button")?.focus();
}

function showProvider(provider) {
  const hasKey = keyProviders.has(provider?.id);
  openDialog(provider ? "编辑服务商" : "添加服务商", providerForm(provider, hasKey), { provider, hasKey });
  updateEndpointHint(dialog.querySelector("form"));
  renderCatalog(dialog.querySelector("form"));
}

function showModel(provider, model) {
  if (model) {
    openDialog("编辑模型", modelForm(config.providers, provider, model), { provider, model });
  } else if (!config.providers.length) {
    openDialog("还没有添加服务商", `<p>是否先添加服务商？</p>
      <div class="actions">${button("取消", "close")}${button("确定", "provider-add", "primary")}</div>`);
  } else if (config.providers.every((item) => item.autoRefresh)) {
    openDialog("添加模型", `<p>现有服务商均通过自动更新加入模型。可以先添加一个手动服务商。</p>
      <div class="actions">${button("取消", "close")}${button("添加服务商", "provider-add", "primary")}</div>`);
  } else {
    const preferred = provider || config.providers.find(({ id }) => id === lastProviderId);
    openDialog("添加模型", modelForm(config.providers, preferred));
  }
}

function updateEndpointHint(form) {
  const protocol = form.elements.apiType.value;
  const sample = protocol === GEMINI ? "https://generativelanguage.googleapis.com/v1beta" :
    isAnthropic(protocol) ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1";
  form.elements.endpoint.placeholder = sample;
  form.querySelector("#endpoint-hint").textContent = `例如 ${sample}，无需填写具体的请求路径。`;
}

function selectedProvider(form) {
  if (dialogState.provider) return dialogState.provider;
  const id = form.elements.provider?.value;
  return config.providers.find((item) => item.id === id);
}

function connection(form) {
  const { provider, hasKey } = dialogState;
  const url = endpointUrl(form.elements.endpoint.value.trim());
  const key = form.elements.apiKey.value.trim();
  if (!key) {
    const previous = provider?.url ? [provider.url] : provider?.models.map((model) => model.url).filter(Boolean) || [];
    if (previous.some((endpoint) => siteScope(endpoint) !== url.origin)) throw new Error("接口来源已变更。请输入用于新地址的 API Key。");
    if (!hasKey) throw new Error("请输入 API Key。");
  }
  return { url: url.href, key, apiType: form.elements.apiType.value, revision: provider?.connectionRevision };
}

function renderCatalog(form) {
  const { catalog } = dialogState;
  const provider = selectedProvider(form);
  const existing = new Set(config.providers.find(({ id }) => id === provider?.id)?.models.map(({ id }) => id));
  const toggle = form.querySelector("[data-auto-refresh]");
  if (toggle) toggle.hidden = catalog === null && (dialogState.connectionChanged || !dialogState.provider?.autoRefresh);
  form.querySelector("[data-catalog]").hidden = catalog === null || form.elements.autoRefresh?.checked;
  form.querySelector("[data-catalog-list]").innerHTML = catalog?.map(({ id, name }) => {
    const added = existing.has(id);
    const display = name === id ? escapeHtml(name) : `${escapeHtml(name)} <small>${escapeHtml(id)}</small>`;
    return `<tr><td><input type="checkbox" data-import value="${escapeHtml(id)}" aria-label="选择 ${escapeHtml(id)}" ${added ? "checked disabled" : ""}></td>
      <td>${display}${added ? "<small>已添加</small>" : ""}</td></tr>`;
  }).join("") || '<tr><td colspan="2">模型目录为空。</td></tr>';
  syncCatalog(form);
}

function syncCatalog(form) {
  const inputs = [...form.querySelectorAll("[data-import]:enabled")];
  for (const input of inputs) input.checked = dialogState.checked.has(input.value);
  const count = inputs.filter((input) => input.checked).length;
  const all = form.querySelector("[data-import-all]");
  all.disabled = inputs.length === 0;
  all.checked = count > 0 && count === inputs.length;
  all.indeterminate = count > 0 && count < inputs.length;
  const add = form.querySelector('[data-action="add-selected-models"]');
  if (add) {
    add.disabled = count === 0;
    add.textContent = count ? `添加所选模型（${count}）` : "添加所选模型";
  } else {
    form.querySelector("[type=submit]").textContent = form.elements.autoRefresh.checked ? "保存"
      : count ? `保存并添加 ${count} 个模型` : "保存服务商";
  }
}

function resetCatalog(form) {
  dialogState.detection = null;
  dialogState.catalog = null;
  dialogState.checked.clear();
  if (form.elements.autoRefresh) {
    dialogState.connectionChanged = true;
    form.elements.autoRefresh.checked = false;
  }
  form.querySelector('[data-action="detect-models"], [data-action="load-models"]').disabled = false;
  form.querySelector("[data-catalog-status]").textContent = "";
  renderCatalog(form);
}

async function detect(buttonElement) {
  const form = buttonElement.form;
  const state = dialogState;
  const ticket = Symbol();
  const status = form.querySelector("[data-catalog-status]");
  const error = form.querySelector(".error");
  error.textContent = "";
  state.detection = ticket;
  buttonElement.disabled = true;
  status.textContent = "正在读取模型目录…";
  try {
    const provider = selectedProvider(form);
    const draft = form.id === "provider-form" ? connection(form) : null;
    const endpoint = draft?.url || provider?.url;
    if (!endpoint) throw new Error("请先编辑服务商填写 API 基础地址。也可以手动填写模型 ID 和接口地址。");
    await requestEndpointAccess(endpoint);
    if (!form.isConnected || state.detection !== ticket) return;
    const catalog = await settings("detect", {
      providerId: provider?.id, connection: draft, revision: provider?.connectionRevision
    });
    if (!form.isConnected || state.detection !== ticket) return;
    state.catalog = catalog;
    state.catalogRevision = provider?.connectionRevision;
    state.checked.clear();
    status.textContent = catalog.length
      ? `检测到 ${catalog.length} 个模型${form.elements.autoRefresh?.checked ? "，保存后将自动加入。" : "。"}` : "模型目录为空。";
    renderCatalog(form);
  } catch (failure) {
    if (!form.isConnected || state.detection !== ticket) return;
    error.textContent = failure.message;
    status.textContent = "";
  } finally {
    if (form.isConnected && state.detection === ticket) {
      state.detection = null;
      buttonElement.disabled = false;
    }
  }
}

async function submitDialog(form, action) {
  const state = dialogState;
  if (state.saving) return;
  state.saving = true;
  form.inert = true;
  form.setAttribute("aria-busy", "true");
  const error = form.querySelector(".error");
  error.textContent = "";
  try {
    const result = await action();
    dialog.close();
    await load();
    if (result.providerId !== undefined) {
      lastProviderId = result.providerId;
      selectTab(result.providerId, true);
    }
    toast(result.message);
  } catch (failure) {
    if (form.isConnected) error.textContent = failure.message;
    else report(failure);
  } finally {
    state.saving = false;
    form.inert = false;
    form.removeAttribute("aria-busy");
  }
}

async function saveProvider(form, data) {
  const name = data.get("serviceName").trim();
  if (!name) throw new Error("请输入服务商名称。");
  const draft = connection(form);
  const { provider, catalog, checked, detection } = dialogState;
  const autoRefresh = data.has("autoRefresh");
  if (detection && autoRefresh) throw new Error("请等模型检测完成。");
  await requestEndpointAccess(draft.url);
  const { providerId, count } = await settings("provider-save", {
    ...draft, name, providerId: provider?.id, autoRefresh, catalogLoaded: catalog !== null,
    models: catalog?.filter(({ id }) => autoRefresh || checked.has(id)) || []
  });
  return { providerId, message: !autoRefresh && count ? `已保存服务商并添加 ${count} 个模型` : "服务商已保存" };
}

async function saveModel(form, data) {
  const provider = selectedProvider(form);
  const modelId = data.get("modelId").trim();
  if (!modelId) throw new Error("请输入模型 ID。");
  if (!provider) throw new Error("请先选择服务商。");
  const fields = modelInput(form, provider);
  await requestEndpointAccess(fields.url || provider.url);
  await settings("model-save", {
    ...fields, modelId, name: data.get("nickname").trim(), toolCalling: data.has("tools"),
    vision: data.has("vision"), editing: Boolean(dialogState.model)
  });
  return { providerId: provider.id, message: dialogState.model ? "模型已保存" : `已添加 ${modelId}` };
}

function modelInput(form, provider) {
  const override = form.elements.override.value.trim();
  const url = override ? endpointUrl(override).href : "";
  if (!url && !provider.url) throw new Error("请先编辑服务商填写 API 基础地址，或为模型填写接口地址。");
  return { url, providerId: provider.id, revision: provider.connectionRevision,
    apiType: form.elements.modelApiType.value, imageOutput: form.elements.imageOutput.checked };
}

async function testModel(trigger) {
  const form = trigger.form;
  const status = form.querySelector("[data-test-status]");
  trigger.disabled = true;
  status.textContent = "正在测试模型…";
  try {
    const { provider, model } = dialogState;
    const fields = modelInput(form, provider);
    await requestEndpointAccess(fields.url || provider.url);
    if (!form.isConnected) return;
    await settings("model-test", { ...fields, modelId: model.id });
    status.textContent = "测试成功，模型返回了响应。";
  } catch (failure) {
    status.textContent = failure.message;
  } finally {
    trigger.disabled = false;
  }
}

async function refreshProvider(provider) {
  if (refreshing.has(provider.id)) return;
  refreshing.add(provider.id);
  render();
  try {
    await requestEndpointAccess(provider.url).catch(() => {});
    const count = await settings("provider-refresh", { providerId: provider.id });
    toast(count ? `已刷新并添加 ${count} 个模型` : "模型已刷新");
  } catch (failure) {
    report(failure);
  } finally {
    refreshing.delete(provider.id);
    await load();
  }
}

function confirmDelete(provider) {
  const impact = removalImpact(provider.id);
  openDialog("删除服务商？", `<form id="delete-provider">
    <p>将删除「${escapeHtml(provider.name)}」、API Key 以及 ${provider.models.length} 个模型。</p>
    ${impact.length ? `<p class="dialog-note">${escapeHtml(impact.join(" · "))}</p>` : ""}
    <p class="error" role="alert"></p>
    <div class="actions">${button("取消", "provider-edit")}
      <button class="batch-delete" type="submit">删除服务商</button></div></form>`, { provider });
}

let deletingModels = false;
async function deleteSelected() {
  if (!selected?.size || deletingModels) return;
  const providerId = activeTab;
  deletingModels = true;
  main.querySelector('[data-action="delete-selected"]').disabled = true;
  try {
    const count = await settings("model-delete", { providerId, modelIds: [...selected] });
    await load();
    if (activeTab === providerId && !siteView()) {
      if (!visibleModels(activeProvider()).length) search = "";
      endSelection();
    }
    if (count) toast(`已删除 ${count} 个模型`);
  } finally {
    deletingModels = false;
    if (selected) syncSelection();
  }
}

function navigate(action) {
  selected = null;
  if (action === "models") location.hash = "models";
  else location.hash = "sites";
  render();
}

async function onClick(target) {
  if (dialogState?.saving || !config) return;
  if (target.hasAttribute("data-tab")) return selectTab(target.dataset.tab, true);
  const provider = activeProvider();
  const form = target.form;
  switch (target.dataset.action) {
    case "models": case "sites": return navigate(target.dataset.action);
    case "close": return dialog.close();
    case "provider-add": return showProvider();
    case "provider-edit": return showProvider(dialogState?.provider || provider);
    case "provider-delete": return confirmDelete(dialogState.provider);
    case "provider-refresh": return refreshProvider(provider);
    case "add": return showModel(provider);
    case "model-edit": return showModel(provider, provider.models.find(({ id }) => id === target.dataset.modelId));
    case "detect-models": case "load-models": return detect(target);
    case "test-model": return testModel(target);
    case "select-models":
      selected = new Set();
      render();
      main.querySelector("[data-pick-all]")?.focus({ preventScroll: true });
      return;
    case "cancel-selection": return endSelection();
    case "delete-selected": return deleteSelected();
    case "add-selected-models": {
      const selectedService = selectedProvider(form);
      const models = dialogState.catalog.filter(({ id }) => dialogState.checked.has(id));
      return submitDialog(form, async () => {
        const count = await settings("model-import", {
          providerId: selectedService.id, revision: dialogState.catalogRevision, models
        });
        return { providerId: selectedService.id, message: count ? `已添加 ${count} 个模型` : "所选模型已在列表中" };
      });
    }
    case "site-add": return openDialog("手动添加网站", originForm());
    case "site-remove":
      await sites("remove", { scope: target.dataset.scope });
      await load();
      toast("已撤销授权");
  }
}

document.addEventListener("click", (event) => {
  const trigger = event.target.closest("button");
  if (trigger) onClick(trigger).catch(report);
});

document.addEventListener("keydown", (event) => {
  if (!event.target.hasAttribute("data-tab")) return;
  const ids = ["", ...config.providers.map(({ id }) => id)];
  const index = ids.indexOf(event.target.dataset.tab);
  const next = {
    ArrowLeft: (index + ids.length - 1) % ids.length, ArrowRight: (index + 1) % ids.length, Home: 0, End: ids.length - 1
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  selectTab(ids[next], true);
});

document.addEventListener("input", ({ target }) => {
  if (target.name === "library-search") {
    search = target.value;
    render();
  }
  if (["endpoint", "apiKey"].includes(target.name)) resetCatalog(target.form);
  if (target.name === "origin") {
    const scope = siteScope(target.value);
    target.form.querySelector("[data-scope]").textContent = scope === FILE_SCOPE ? "将允许所有本地文件查看并调用模型。"
      : scope ? `将允许 ${scope} 下的所有页面查看并调用模型。` : "授权范围包含同一来源下的所有页面。";
  }
});

document.addEventListener("change", ({ target }) => {
  const { form } = target;
  if (target.name === "provider") resetCatalog(form);
  if (target.name === "apiType") {
    updateEndpointHint(form);
    resetCatalog(form);
  }
  if (target.name === "autoRefresh") renderCatalog(form);
  if (target.hasAttribute("data-import-all")) {
    const inputs = target.checked ? [...form.querySelectorAll("[data-import]:enabled")] : [];
    dialogState.checked = new Set(inputs.map((input) => input.value));
    syncCatalog(form);
  }
  if (target.hasAttribute("data-import")) {
    if (target.checked) dialogState.checked.add(target.value);
    else dialogState.checked.delete(target.value);
    syncCatalog(form);
  }
  if (target.dataset.assignment) {
    const value = target.value;
    settings("assignment", { slot: target.dataset.assignment, target: value ? JSON.parse(value) : null })
      .then(() => toast("模型分配已保存"), (error) => { report(error); load().catch(report); });
  }
  if (selected && target.hasAttribute("data-pick-all")) {
    selected = new Set(target.checked ? visibleModels(activeProvider()).map(({ id }) => id) : []);
    syncSelection();
  }
  if (selected && target.hasAttribute("data-pick")) {
    if (target.checked) selected.add(target.dataset.pick);
    else selected.delete(target.dataset.pick);
    syncSelection();
  }
});

dialog.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  if (form.id === "provider-form") submitDialog(form, () => saveProvider(form, data));
  if (form.id === "model-form") submitDialog(form, () => saveModel(form, data));
  if (form.id === "origin-form") submitDialog(form, async () => {
    const scope = siteScope(data.get("origin"));
    if (!scope) throw new Error("请输入 HTTP、HTTPS 网站地址或 file://。");
    await sites("add", { scope });
    return { message: `已授权 ${scope}` };
  });
  if (form.id === "delete-provider") submitDialog(form, async () => {
    await settings("provider-delete", { providerId: dialogState.provider.id });
    return { providerId: "", message: "服务商已删除" };
  });
});

dialog.addEventListener("cancel", (event) => {
  if (dialogState?.saving) event.preventDefault();
});
dialog.addEventListener("close", () => {
  if (dialog.open) return;
  dialogState = null;
  dialog.replaceChildren();
  returnFocus?.focus({ preventScroll: true });
});

extensionApi.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[CONFIG_KEY]) load().catch(report);
});
window.addEventListener("focus", () => {
  if (siteView()) load().catch(report);
});
window.addEventListener("hashchange", () => {
  selected = null;
  render();
});
load().catch((error) => {
  main.removeAttribute("aria-busy");
  main.textContent = error.message;
});
