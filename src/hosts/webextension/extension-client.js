import { extensionApi } from "./api.js";

export async function sendExtensionMessage(source, action, data) {
  const result = await extensionApi.runtime.sendMessage({ source, action, ...data });
  if (!result?.ok) throw new Error(result?.error?.message || "Modora 暂时无响应，请重试。");
  return result.response;
}
