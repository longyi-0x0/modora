import { normalizeConfig } from "../../core/config.js";
import { repairAssignments } from "../../core/model-resolver.js";
import { extensionApi } from "./api.js";
import { FILE_SCOPE, siteScope } from "./site-scope.js";

export const CONFIG_KEY = "modora.config";
const CREDENTIALS_KEY = "modora.credentials";
let writes = Promise.resolve();

export async function readSettings() {
  const stored = await extensionApi.storage.local.get([CONFIG_KEY, CREDENTIALS_KEY]);
  const config = normalizeConfig(stored[CONFIG_KEY] ?? { authorizedOrigins: [FILE_SCOPE] });
  config.authorizedOrigins = Array.from(new Set(config.authorizedOrigins
    .map((scope) => scope === "null" ? FILE_SCOPE : siteScope(scope)).filter(Boolean)));
  repairAssignments(config);
  return { config, credentials: stored[CREDENTIALS_KEY] || {} };
}

export function updateSettings(mutate) {
  const update = writes.then(async () => {
    const { config, credentials } = await readSettings();
    const result = mutate(config, credentials);
    repairAssignments(config);
    await extensionApi.storage.local.set({ [CONFIG_KEY]: config, [CREDENTIALS_KEY]: credentials });
    return result;
  });
  writes = update.catch(() => {});
  return update;
}
