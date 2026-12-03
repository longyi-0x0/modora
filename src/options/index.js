const slots = ["default", "low", "medium", "high", "xhigh"];
let config;
let credentials;

const $ = (id) => document.getElementById(id);
const status = (message) => {
  $("status").textContent = message;
  setTimeout(() => {
    if ($("status").textContent === message) $("status").textContent = "";
  }, 2800);
};

async function load() {
  const values = await chrome.storage.local.get(["modora.config", "modora.credentials"]);
  config = values["modora.config"] || {
    schemaVersion: 1,
    providers: [],
    slots: Object.fromEntries(slots.map((slot) => [slot, null])),
    authorizedOrigins: [],
    limits: { globalPerMinute: 30, sitePerMinute: 10, requestTimeoutMs: 120000, maxOutputTokens: 8192 }
  };
  if (!config.slots) config.slots = Object.fromEntries(slots.map((slot) => [slot, null]));
  if (!config.authorizedOrigins) config.authorizedOrigins = [];
  credentials = values["modora.credentials"] || {};
  render();
}

async function save() {
  await chrome.storage.local.set({ "modora.config": config, "modora.credentials": credentials });
  status("已保存");
}

async function requestHostPermission(url) {
  const originPattern = `${new URL(url).origin}/*`;
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  if (!granted) throw new Error(`未授予 Host Permission: ${originPattern}`);
  return originPattern;
}

function render() {
  renderProviders();
  renderSlots();
  $("origins").innerHTML =
    (config.authorizedOrigins || [])
      .map(
        (origin) =>
          `<li>${escapeHtml(origin)} <button type="button" class="danger remove" data-origin="${escapeHtml(origin)}">撤销</button></li>`
      )
      .join("") || '<li class="muted">尚未授权网站</li>';
}

function renderProviders() {
  $("model-provider").innerHTML =
    '<option value="">选择 Provider</option>' +
    config.providers
      .map((provider) => `<option value="${escapeHtml(provider.id)}">${escapeHtml(provider.name)}</option>`)
      .join("");

  $("providers").innerHTML =
    config.providers
      .map((provider) => {
        const models =
          provider.models
            .map(
              (model) =>
                `<div class="model-row"><span>${escapeHtml(model.name)} <code>${escapeHtml(model.id)}</code></span><span class="muted">${escapeHtml(model.url || "未设置 Endpoint")}</span></div>`
            )
            .join("") || '<span class="muted">尚未添加 Model</span>';
        return `<article class="provider"><button type="button" class="danger remove" data-provider="${escapeHtml(provider.id)}">删除</button><strong>${escapeHtml(provider.name)}</strong> <span class="muted">${escapeHtml(provider.apiType)}</span><div>${models}</div></article>`;
      })
      .join("") || '<p class="muted">还没有 Provider。</p>';
}

function renderSlots() {
  const options = [
    '<option value="">未配置</option>',
    ...config.providers.flatMap((provider) =>
      provider.models.map(
        (model) =>
          `<option value="${escapeHtml(provider.id)}/${escapeHtml(model.id)}">${escapeHtml(provider.name)} / ${escapeHtml(model.name)}</option>`
      )
    )
  ].join("");

  $("slots").innerHTML = slots
    .map((slot) => {
      const target = config.slots[slot];
      const value = target ? `${target.providerId}/${target.modelId}` : "";
      const html = options.replace(`value="${value}"`, `value="${value}" selected`);
      return `<label class="slot"><strong>${slot}</strong><select data-slot="${slot}">${html}</select></label>`;
    })
    .join("");
}

$("provider-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("provider-id").value.trim();
  if (config.providers.some((item) => item.id === id)) return status("Provider ID 已存在");
  config.providers.push({
    id,
    name: $("provider-name").value.trim(),
    vendor: "customendpoint",
    apiType: $("api-type").value,
    enabled: true,
    models: []
  });
  if ($("api-key").value) credentials[id] = $("api-key").value;
  event.target.reset();
  await save();
  render();
});

$("model-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const provider = config.providers.find((item) => item.id === $("model-provider").value);
  if (!provider) return status("请先选择 Provider");
  const model = {
    id: $("model-id").value.trim(),
    name: $("model-name").value.trim(),
    url: $("model-url").value.trim(),
    enabled: true,
    toolCalling: $("model-tools").checked,
    vision: $("model-vision").checked
  };
  if (provider.models.some((item) => item.id === model.id)) return status("Model ID 已存在");
  try {
    await requestHostPermission(model.url);
  } catch (error) {
    return status(error.message || "Host Permission 授权失败");
  }
  provider.models.push(model);
  event.target.reset();
  await save();
  render();
});

$("providers").addEventListener("click", async (event) => {
  const id = event.target.dataset.provider;
  if (!id) return;
  config.providers = config.providers.filter((provider) => provider.id !== id);
  delete credentials[id];
  for (const slot of slots) {
    if (config.slots[slot]?.providerId === id) config.slots[slot] = null;
  }
  await save();
  render();
});

$("slots").addEventListener("change", async (event) => {
  const slot = event.target.dataset.slot;
  if (!slot) return;
  const [providerId, modelId] = event.target.value.split("/");
  config.slots[slot] = providerId && modelId ? { providerId, modelId } : null;
  await save();
});

$("origin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const origin = new URL($("origin").value).origin;
    config.authorizedOrigins = [...new Set([...(config.authorizedOrigins || []), origin])];
    event.target.reset();
    await save();
    render();
  } catch {
    status("请输入有效 Origin，例如 https://example.com");
  }
});

$("origins").addEventListener("click", async (event) => {
  const origin = event.target.dataset.origin;
  if (!origin) return;
  config.authorizedOrigins = config.authorizedOrigins.filter((item) => item !== origin);
  await save();
  render();
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );
}

load();
