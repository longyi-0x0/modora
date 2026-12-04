import { runtimeError } from "../../core/model-resolver.js";
import { endpointUrl } from "../../core/provider-connection.js";
import { extensionApi } from "./api.js";

const supportsPortPatterns = new URL(extensionApi.runtime.getURL("/")).protocol === "chrome-extension:";

export function fileAccessAllowed() {
  return extensionApi.extension?.isAllowedFileSchemeAccess?.() ?? Promise.resolve(true);
}

function endpointPattern(endpoint) {
  const url = endpointUrl(endpoint);
  const host = supportsPortPatterns ? url.host : url.hostname;
  return `${url.protocol}//${host}/*`;
}

export async function requestEndpointAccess(endpoint) {
  const pattern = endpointPattern(endpoint);
  if (!(await extensionApi.permissions.request({ origins: [pattern] }))) throw permissionError(pattern);
}

export async function ensureEndpointAccess(endpoint) {
  const pattern = endpointPattern(endpoint);
  if (!(await extensionApi.permissions.contains({ origins: [pattern] }))) throw permissionError(pattern);
}

function permissionError(pattern) {
  return runtimeError("HOST_PERMISSION_REQUIRED", `浏览器未授予访问此服务商的权限（${pattern}）。`);
}
