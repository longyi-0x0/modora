export const pageAddressPrompt = "请输入 HTTP、HTTPS 或 file:/// 网页地址。";

export function pageScope(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    if (url.username || url.password) return "";
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    if (url.protocol === "file:" && url.pathname !== "/") {
      url.search = "";
      url.hash = "";
      url.pathname = url.pathname.replace(/^\/[a-z]:\//, (drive) => drive.toUpperCase());
      return url.href;
    }
  } catch {}
  return "";
}
