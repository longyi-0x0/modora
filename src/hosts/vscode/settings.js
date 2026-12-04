import { normalizeConfig } from "../../core/config.js";
import { availableModels, MODEL_SLOTS, repairAssignments, runtimeError } from "../../core/model-resolver.js";
import { ANTHROPIC, endpointUrl, OPENAI, providerVendor } from "../../core/provider-connection.js";

export function createSettings(secrets) {
  const storageKey = "modora.settings";
  let writes = Promise.resolve();

  async function readSettings() {
    const stored = JSON.parse(await secrets.get(storageKey) || "{}");
    const config = normalizeConfig(stored.config);
    repairAssignments(config);
    return { config, credentials: stored.credentials || {} };
  }

  function updateSettings(mutate) {
    const update = writes.then(async () => {
      const settings = await readSettings();
      mutate(settings.config, settings.credentials);
      repairAssignments(settings.config);
      await secrets.store(storageKey, JSON.stringify(settings));
    });
    writes = update.catch(() => {});
    return update;
  }

  async function ensureEndpointAccess(endpoint) {
    const origin = endpointUrl(endpoint).origin;
    const { config } = await readSettings();
    if (!availableModels(config).some((entry) => endpointUrl(entry.endpoint).origin === origin)) {
      throw runtimeError("HOST_PERMISSION_REQUIRED", "请在 Modora 中重新配置此模型的服务地址。");
    }
  }

  return { readSettings, updateSettings, ensureEndpointAccess };
}

export function siteOrigin(value) {
  try {
    return endpointUrl(value).origin;
  } catch { return ""; }
}

export function settingsCommands(window, { readSettings, updateSettings }, activeUrl) {
  const input = (options) => window.showInputBox({ ignoreFocusOut: true, ...options });
  const required = (value) => value.trim() ? undefined : "此项为必填。";
  const pick = (items, title) => window.showQuickPick(items, { title, ignoreFocusOut: true });

  return {
    async configureModel() {
      const { config, credentials } = await readSettings();
      const choice = await pick([
        { label: "添加服务商" },
        ...config.providers.map((provider) => ({ label: provider.name, description: provider.url, provider }))
      ], "Modora · 选择服务商");
      if (!choice) return;
      const provider = choice.provider;
      const name = await input({ title: "服务商名称", value: provider?.name, validateInput: required });
      if (name === undefined) return;
      const api = await pick([
        { label: "OpenAI Chat Completions", value: OPENAI },
        { label: "Anthropic Messages", value: ANTHROPIC }
      ], "Modora · 选择接口协议");
      if (!api) return;
      const address = await input({ title: "API 基础地址", value: provider?.url, validateInput: (value) => {
        if (!siteOrigin(value)) return "请输入 HTTP 或 HTTPS 接口地址。";
      } });
      if (address === undefined) return;
      const url = endpointUrl(address).href;
      const keepKey = Boolean(provider && credentials[provider.id] &&
        siteOrigin(provider.url) === siteOrigin(url) && provider.apiType === api.value);
      const key = await input({ title: "API Key", password: true, validateInput: keepKey ? undefined : required,
        prompt: keepKey ? "留空保留当前密钥。" : "密钥将保存到 VS Code 的密钥存储。" });
      if (key === undefined) return;
      const modelId = await input({ title: "模型 ID", validateInput: required });
      if (modelId === undefined) return;

      await updateSettings((current, keys) => {
        const existing = current.providers.find(({ id }) => id === provider?.id);
        if (!key.trim() && (!existing || !keys[existing.id] ||
          siteOrigin(existing.url) !== siteOrigin(url) || existing.apiType !== api.value)) {
          throw new Error("服务商连接已变更，请重新配置模型并输入 API Key。");
        }
        const target = existing ?? { id: crypto.randomUUID(), enabled: true, models: [] };
        Object.assign(target, { name: name.trim(), apiType: api.value, url, vendor: providerVendor(url) });
        const id = modelId.trim();
        if (!target.models.some((model) => model.id === id)) target.models.push({ id, name: id, enabled: true });
        if (!existing) current.providers.push(target);
        if (key.trim()) keys[target.id] = key.trim();
      });
      void window.showInformationMessage("Modora 已保存模型。");
    },

    async assignSlot() {
      const { config } = await readSettings();
      const models = availableModels(config);
      if (!models.length) throw new Error("请先运行 Modora: 配置模型。");
      const slot = await pick(MODEL_SLOTS.map((id) => ({ label: id === "default" ? "Auto (default)" : id, id })),
        "Modora · 选择档位");
      if (!slot) return;
      const selected = await pick(models.map(({ model, provider, target }) => ({
        label: model.name, description: provider.name, target
      })), "Modora · 选择模型");
      if (selected) await updateSettings((current) => { current.slots[slot.id] = selected.target; });
    },

    async authorizeSite() {
      const url = await input({ title: "Modora · 授权网站", value: siteOrigin(activeUrl()),
        prompt: "允许此来源的网页调用你的模型。授权范围包含协议、主机和端口。",
        validateInput: (value) => siteOrigin(value) ? undefined : "请输入 HTTP 或 HTTPS 网站地址。" });
      if (url === undefined) return;
      const origin = siteOrigin(url);
      await updateSettings((config) => {
        if (!config.authorizedOrigins.includes(origin)) config.authorizedOrigins.push(origin);
      });
      void window.showInformationMessage(`Modora 已授权 ${origin}。`);
    },

    async revokeSite() {
      const { config } = await readSettings();
      if (!config.authorizedOrigins.length) {
        void window.showInformationMessage("Modora 暂无已授权的网站。");
        return;
      }
      const selected = await pick(config.authorizedOrigins, "Modora · 撤销网站授权");
      if (selected) await updateSettings((current) => {
        current.authorizedOrigins = current.authorizedOrigins.filter((origin) => origin !== selected);
      });
    }
  };
}
