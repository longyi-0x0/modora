import { extensionApi } from "../api.js";
import { sendExtensionMessage } from "../extension-client.js";
import { FILE_SCOPE } from "../site-scope.js";

const token = new URLSearchParams(location.search).get("request");
const content = document.getElementById("authorization-content");
const error = document.getElementById("authorization-error");
const manageModels = document.getElementById("manage-models");
let tabId;
let status;

async function load() {
  if (!token && tabId === undefined) {
    const [tab] = await extensionApi.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  }
  status = await sendExtensionMessage("modora-sites", "status", { token, tabId });
  render();
}

function render() {
  content.removeAttribute("aria-busy");
  manageModels.hidden = !status?.grant && Boolean(status?.scope);
  if (!status) {
    content.innerHTML = token ? "<h1>授权请求已结束</h1><p class='sub'>可回到原网页重试。</p>" :
      "<h1>当前页面无法授权</h1><p class='sub'>请在要授权的网页上打开 Modora。</p>";
    return;
  }
  content.innerHTML = '<h1></h1><p class="scope"></p><p class="sub"></p>';
  const file = status.scope === FILE_SCOPE;
  content.querySelector("h1").textContent = status.grant ? "当前页面已授权" : "允许此网站使用模型？";
  content.querySelector(".scope").textContent = file ? "本地文件 file://" : status.scope;
  const description = content.querySelector(".sub");
  if (!status.fileAccess) {
    description.textContent = "请先在浏览器扩展详情中开启「允许访问文件网址」。";
    return;
  }
  if (status.grant) {
    description.textContent = status.grant === "always"
      ? file ? "始终允许所有本地文件。" : "始终允许此来源下的所有页面。"
      : "仅授权此标签页，离开该来源后失效。";
    content.insertAdjacentHTML("beforeend", '<button type="button" class="revoke" data-action="revoke">撤销授权</button>');
    return;
  }
  description.textContent = "此站点的脚本可以查看和调用模型，调用可能产生费用。";
  content.insertAdjacentHTML("beforeend", `<label class="field">有效期<select id="duration">
    <option value="tab">仅此标签页</option>
    <option value="always">${file ? "始终允许所有本地文件" : "始终允许此网站"}</option>
    </select></label>
    <div class="popup-actions">
      <button type="button" class="text-button" data-action="deny">拒绝</button>
      <button type="button" class="primary" data-action="allow">允许</button>
    </div>`);
}

content.addEventListener("click", async (event) => {
  const action = event.target.closest("button")?.dataset.action;
  if (!action) return;
  const duration = document.getElementById("duration")?.value;
  error.textContent = "";
  for (const control of content.querySelectorAll("button, select")) control.disabled = true;
  try {
    await sendExtensionMessage("modora-sites", action, { token, tabId, scope: status.scope, duration });
    if (token || action === "deny") window.close();
    else await load();
  } catch (failure) {
    error.textContent = failure.message;
    for (const control of content.querySelectorAll("button, select")) control.disabled = false;
  }
});

load().catch((failure) => {
  content.removeAttribute("aria-busy");
  error.textContent = failure.message;
});
