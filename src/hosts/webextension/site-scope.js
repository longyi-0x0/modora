export const FILE_SCOPE = "file://";

export function siteScope(value) {
  if (typeof value !== "string") return null;
  if (value.trim() === FILE_SCOPE) return FILE_SCOPE;
  try {
    const url = new URL(value);
    if (url.protocol === "file:") return FILE_SCOPE;
    if (["http:", "https:"].includes(url.protocol)) return url.origin;
  } catch {}
  return null;
}
