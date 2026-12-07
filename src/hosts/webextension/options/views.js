import { availableModels, modelCapabilities, sameTarget } from "../../../core/model-resolver.js";
import { isAnthropic } from "../../../core/provider-connection.js";
import { ANTHROPIC, GEMINI, IMAGES, OPENAI, RESPONSES, TASK_DEFAULTS } from "../../../core/protocols.js";
import { FILE_SCOPE } from "../site-scope.js";

export const TIERS = [["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "最高"]];
const generationSlots = [["image", "图片生成"], ["generate", "通用生成"]];

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

export function button(label, action, style = "", data = "") {
  return `<button type="button" data-action="${action}" class="${style}" ${data}>${escapeHtml(label)}</button>`;
}

export function tabs(config, activeTab) {
  const entries = [{ id: "", name: "Modora" }, ...config.providers];
  return `<div class="tabbar">
    <div class="tabs" role="tablist" aria-label="Modora 与服务商">
      ${entries.map((provider, index) => {
        const current = provider.id === activeTab;
        const indicator = provider.autoRefresh ? '<span class="tab-refresh" aria-label="自动更新" title="自动更新">↻</span>' : "";
        return `<button type="button" id="tab-${index}" role="tab" aria-controls="model-panel"
          aria-selected="${current}" tabindex="${current ? 0 : -1}" data-tab="${escapeHtml(provider.id)}">${escapeHtml(provider.name)}${indicator}</button>`;
      }).join("")}
    </div>
    <div class="tab-actions"><button type="button" class="icon-action" data-action="provider-add" aria-label="添加服务商" title="添加服务商">
      <span class="add-icon" aria-hidden="true">＋</span></button></div>
  </div>`;
}

export function assignments(config) {
  const available = availableModels(config);
  return `<div class="intro between panel-heading">
    <div><h1>模型分配</h1><p class="sub">未分配的档位使用最近的已配置档位，等距优先较低档。</p></div>
    ${button("＋ 添加模型", "add", "primary")}
  </div>
  <div class="assignments">${[["default", "Auto"], ...TIERS, ...generationSlots].map(([slot, label]) => {
    const task = TASK_DEFAULTS.includes(slot) ? slot : "chat";
    const models = available.filter(({ provider, model }) =>
      modelCapabilities(model, model.apiType || provider.apiType).tasks.includes(task));
    const auto = slot === "default";
    const defaults = auto || task !== "chat";
    const title = defaults ? label : `${label}档`;
    const current = task === "chat" ? config.slots[slot] : config.taskDefaults?.[task];
    const options = models.map(({ provider, model, target }) =>
      `<option value="${escapeHtml(JSON.stringify(target))}" ${sameTarget(current, target) ? "selected" : ""}>
        ${escapeHtml(`${provider.name} / ${model.name}`)}</option>`).join("");
    const placeholder = models.length ? (auto ? "" : '<option value="">未指定</option>') : '<option value="">没有可用模型</option>';
    return `<label class="assignment"><span><strong>${title}</strong><small>${defaults ? "网页未指定模型时优先使用" : slot}</small></span>
      <select data-assignment="${slot}" aria-label="${title} 模型" ${models.length ? "" : "disabled"}>${placeholder}${options}</select></label>`;
  }).join("")}</div>`;
}

export function providerPanel(config, provider, models, search, selected, refreshing) {
  const total = provider.models.length;
  const primary = provider.autoRefresh
    ? button("刷新模型", "provider-refresh", "", refreshing ? "disabled" : "")
    : button("＋ 添加模型", "add", "primary");
  const bulk = !provider.autoRefresh && total ? button("批量删除", "select-models", "text-button") : "";
  const actions = selected
    ? button("取消", "cancel-selection", "text-button") + button("删除选中", "delete-selected", "batch-delete", "disabled")
    : bulk + button("编辑", "provider-edit", "text-button") + primary;
  const successTime = provider.refreshedAt
    ? new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(provider.refreshedAt) : "";
  const status = refreshing ? "正在刷新…" : successTime ? `上次成功刷新 ${successTime}` : "";
  const searchField = total >= 6 || search
    ? `<input class="ledger-search" name="library-search" type="search" aria-label="搜索模型" placeholder="搜索模型名称或 ID" value="${escapeHtml(search)}">`
    : "";
  const header = selected
    ? `<div class="ledger-head">
        <label class="pick" for="select-all"><input id="select-all" type="checkbox" data-pick-all></label>
        <div class="select-all-label"><label for="select-all">${search.trim() ? "全选筛选结果" : "全选"}</label><span>模型名称 / ID</span></div>
      </div>`
    : '<div class="ledger-head"><span>模型名称 / ID</span></div>';
  const empty = total ? "找不到匹配的模型。" : provider.autoRefresh
    ? "还没有模型。刷新后会加入返回的模型。" : "还没有模型。可以点击「添加模型」。";
  return `<div class="intro between panel-heading">
    <div><div class="row provider-title"><h1>${escapeHtml(provider.name)}</h1>
      ${provider.autoRefresh ? `<small role="status">${status}</small>` : ""}</div>
      <div class="error" role="alert">${escapeHtml(refreshing ? "" : provider.refreshError)}</div></div>
    <div class="row panel-actions">${actions}</div></div>
    <div class="ledger${selected ? " selecting" : ""}">${searchField}
      ${selected ? '<div class="delete-impact" data-delete-impact role="status"></div>' : ""}
      ${models.length ? header + models.map((model) => modelRow(config, provider, model, selected)).join("")
        : `<p class="empty-library">${empty}</p>`}
    </div>`;
}

function modelRow(config, provider, model, selected) {
  const chips = [["default", "Auto"], ...TIERS, ...generationSlots].filter(([slot]) =>
    sameTarget(TASK_DEFAULTS.includes(slot) ? config.taskDefaults?.[slot] : config.slots[slot], { providerId: provider.id, modelId: model.id }))
    .map(([slot, label]) => `<span class="tier-chip">${label}${slot === "default" || TASK_DEFAULTS.includes(slot) ? "" : "档"}</span>`).join("");
  const name = escapeHtml(model.name);
  const key = escapeHtml(model.id);
  const pick = selected ? `<label class="pick"><input type="checkbox" data-pick="${key}" aria-label="选中 ${name}"></label>` : "";
  const title = selected ? `<strong>${name}</strong>`
    : button(model.name, "model-edit", "text-button", `data-model-id="${key}"`);
  const initials = escapeHtml(Array.from(provider.name)[0] || "");
  return `<div class="ledger-row">${pick}<div class="row model-info">
    <span aria-hidden="true" class="avatar${provider.vendor === "deepseek" ? " ds" : ""}">${initials}</span>
    <div><div class="model-title">${title}${chips}${model.enabled ? "" : '<span class="tier-chip">已停用</span>'}</div>
      <small>${key}</small></div>
  </div></div>`;
}

export function catalogView(manual = false) {
  return `<div class="catalog-result" data-catalog-status role="status"></div>
    <div class="catalog-results" data-catalog hidden>
      <table class="catalog-list" aria-label="检测到的模型">
        <thead><tr><th scope="col"><label class="check"><input type="checkbox" data-import-all> 全选</label></th>
        <th scope="col">模型名</th></tr></thead>
        <tbody data-catalog-list></tbody>
      </table>
      ${manual ? `<div class="popup-actions catalog-actions">${button("添加所选模型", "add-selected-models")}</div>` : ""}
    </div>`;
}

export function providerForm(provider, hasKey) {
  const defaultUrl = provider?.url || "";
  return `<form id="provider-form">
    <label class="field">服务商名称<input required name="serviceName" value="${escapeHtml(provider?.name || "")}" placeholder="例如 OpenAI"></label>
    <label class="field">接口协议<select name="apiType">
      <option value="${OPENAI}">OpenAI 兼容</option>
      <option value="${ANTHROPIC}" ${isAnthropic(provider?.apiType) ? "selected" : ""}>Anthropic Messages</option>
      <option value="${RESPONSES}" ${provider?.apiType === RESPONSES ? "selected" : ""}>OpenAI Responses</option>
      <option value="${GEMINI}" ${provider?.apiType === GEMINI ? "selected" : ""}>Google Gemini</option>
    </select></label>
    <label class="field">API 基础地址<input type="url" required name="endpoint" value="${escapeHtml(defaultUrl)}" aria-describedby="endpoint-hint">
      <small id="endpoint-hint"></small></label>
    <label class="field">${hasKey ? "更换 API Key" : "API Key"}
      <input name="apiKey" type="password" autocomplete="new-password" placeholder="${hasKey ? "已配置密钥，留空保留" : "输入服务商提供的密钥"}"></label>
    <div class="discovery-actions">
      <label class="check" data-auto-refresh ${provider?.autoRefresh ? "" : "hidden"}>
        <input type="checkbox" name="autoRefresh" ${provider?.autoRefresh ? "checked" : ""}> 自动更新</label>
      ${button("检测模型", "detect-models")}
    </div>
    ${catalogView()}
    <p class="error" role="alert"></p>
    <div class="actions provider-actions">
      ${provider ? button("删除服务商", "provider-delete", "batch-delete") : "<span></span>"}
      <div class="row">${button("取消", "close")}<button class="primary" type="submit">保存服务商</button></div>
    </div>
  </form>`;
}

export function modelForm(providers, provider, model) {
  const service = model ? `<div class="dialog-note">服务商　${escapeHtml(provider.name)}</div>` :
    `<label class="field">服务商<select required name="provider">${providers.filter((item) => !item.autoRefresh).map((item) =>
      `<option value="${escapeHtml(item.id)}" ${item.id === provider?.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select></label>`;
  const catalog = model ? "" : `<div class="discovery-actions">${button("加载模型列表", "load-models")}</div>${catalogView(true)}`;
  const test = model ? `<div class="dialog-note">${button("测试模型", "test-model")}
    <small>发送一条测试请求，实际调用可能计费。</small><div data-test-status role="status"></div></div>` : "";
  return `<form id="model-form">${service}${catalog}
    <label class="field">${model ? "模型 ID" : "手动填写模型 ID"}<input name="modelId" required value="${escapeHtml(model?.id || "")}"
      ${model ? "readonly" : ""} placeholder="输入服务商提供的模型 ID" autocomplete="off"></label>
    <details ${model ? "open" : ""}>
      <summary>更多选项</summary>
      <label class="field">显示名称<input name="nickname" value="${escapeHtml(model?.name || "")}" placeholder="默认使用模型 ID"></label>
      <label class="field">接口地址覆盖<input name="override" inputmode="url" value="${escapeHtml(model?.url || "")}" placeholder="留空以继承服务商地址"></label>
      <label class="field">模型接口<select name="modelApiType">
        <option value="">继承服务商协议</option>
        <option value="${IMAGES}" ${model?.apiType === IMAGES ? "selected" : ""}>OpenAI Images（GPT Image）</option>
        <option value="${RESPONSES}" ${model?.apiType === RESPONSES ? "selected" : ""}>OpenAI Responses</option>
        <option value="${GEMINI}" ${model?.apiType === GEMINI ? "selected" : ""}>Google Gemini</option>
      </select></label>
      <label class="check"><input type="checkbox" name="tools" ${model?.toolCalling ? "checked" : ""}>工具调用</label>
      <label class="check"><input type="checkbox" name="vision" ${model?.vision ? "checked" : ""}>图像输入</label>
      <label class="check"><input type="checkbox" name="imageOutput" ${model?.imageOutput ? "checked" : ""}>图像输出（Responses 或 Gemini）</label>
    </details>${test}
    <p class="error" role="alert"></p>
    <div class="actions">${button("取消", "close")}<button class="primary" type="submit">${model ? "保存模型" : "添加模型"}</button></div>
  </form>`;
}

export function sitePage(config, fileAccess) {
  return `<div class="intro between"><div><h1>网站授权</h1><p class="sub">网站首次调用模型 API 时会请求授权。</p></div>
    ${button("＋", "site-add", "primary plus", 'aria-label="手动添加网站" title="手动添加网站"')}</div>
    ${config.authorizedOrigins.map((scope) => {
      const file = scope === FILE_SCOPE;
      return `<div class="site between"><div><strong>${file ? "本地文件 file://" : escapeHtml(scope)}</strong>
        <p class="sub">${file ? "所有本地文件" : "此来源下的所有页面"}</p>
        ${file && !fileAccess ? '<p class="error">请在浏览器扩展详情中开启「允许访问文件网址」。</p>' : ""}
        </div>${button("撤销", "site-remove", "text-button", `data-scope="${escapeHtml(scope)}"`)}</div>`;
    }).join("") || '<p class="empty-library">暂无长期授权。</p>'}`;
}

export function originForm() {
  return `<form id="origin-form">
    <label class="field">网站地址<input required name="origin" placeholder="https://example.com 或 file://" autocomplete="off"></label>
    <p class="dialog-note" data-scope>授权范围包含同一来源下的所有页面。</p>
    <p class="error" role="alert"></p>
    <div class="actions">${button("取消", "close")}<button type="submit" class="primary">添加授权</button></div>
  </form>`;
}
