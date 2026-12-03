const $ = (id) => document.getElementById(id);
const output = $("output");
const status = $("status");
const modelSelect = $("model");

function selectedModel() {
  const value = modelSelect.value;
  if (!value) return "default";
  if (value.startsWith("slot:")) return value.slice(5);
  const [providerId, modelId] = value.split("/");
  return { providerId, modelId };
}

function setStatus(message, isError = false) {
  status.textContent = message;
  status.style.color = isError ? "#9b1c1c" : "";
}

function ensureLlm() {
  if (!window.llm) {
    throw Object.assign(new Error("未检测到 window.llm。请安装并启用 Modora 扩展。"), {
      name: "LLMError",
      code: "RUNTIME_UNAVAILABLE",
      retryable: false
    });
  }
  return window.llm;
}

function describeError(error) {
  if (error?.code === "SITE_NOT_AUTHORIZED") {
    return "当前 Origin 未授权。请打开 Modora 设置页，授权本示例站点。";
  }
  if (error?.code === "MODEL_SLOT_NOT_CONFIGURED") {
    return "所选 Slot 尚未绑定模型。请到设置页配置，或改选具体模型。";
  }
  return error?.message || String(error);
}

async function refreshModels() {
  try {
    const llm = ensureLlm();
    const providers = await llm.list();
    const slotOptions = ["default", "low", "medium", "high", "xhigh"]
      .map((slot) => `<option value="slot:${slot}">Slot · ${slot}</option>`)
      .join("");
    const modelOptions = providers
      .flatMap((provider) =>
        provider.models.map(
          (model) =>
            `<option value="${provider.id}/${model.id}">${provider.name} / ${model.name}</option>`
        )
      )
      .join("");
    modelSelect.innerHTML = `${slotOptions}${modelOptions || ""}`;
    setStatus(providers.length ? `已加载 ${providers.length} 个 Provider` : "目录为空：请先在扩展里配置模型");
  } catch (error) {
    modelSelect.innerHTML = '<option value="slot:default">Slot · default</option>';
    setStatus(describeError(error), true);
  }
}

async function runChat() {
  output.textContent = "";
  setStatus("请求中…");
  try {
    const llm = ensureLlm();
    const result = await llm.chat({
      model: selectedModel(),
      messages: [{ role: "user", content: $("prompt").value.trim() }]
    });
    output.textContent = result.message?.content || JSON.stringify(result, null, 2);
    setStatus(`完成 · finishReason=${result.finishReason}`);
  } catch (error) {
    output.textContent = "";
    setStatus(describeError(error), true);
  }
}

async function runStream() {
  output.textContent = "";
  setStatus("流式请求中…");
  try {
    const llm = ensureLlm();
    const stream = await llm.stream({
      model: selectedModel(),
      messages: [{ role: "user", content: $("prompt").value.trim() }]
    });
    for await (const chunk of stream) {
      if (chunk.type === "text_delta") output.textContent += chunk.text;
      if (chunk.type === "done") setStatus(`完成 · finishReason=${chunk.response?.finishReason || "stop"}`);
    }
  } catch (error) {
    setStatus(describeError(error), true);
  }
}

$("chat").addEventListener("click", runChat);
$("stream").addEventListener("click", runStream);
$("refresh").addEventListener("click", refreshModels);
refreshModels();
