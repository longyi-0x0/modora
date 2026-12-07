import { imageOptions, isImagePart } from "../content.js";
import { runtimeError } from "../model-resolver.js";

export function imageRequest(options, model) {
  const { prompt, size, image } = imageOptions(options);
  const payload = { model: model.id, prompt, ...(size && { size }) };
  if (image === undefined) {
    return { path: "images/generations", body: JSON.stringify(payload), contentType: "application/json" };
  }
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) form.append(key, value);
  const data = Uint8Array.from(atob(image.data), (character) => character.charCodeAt(0));
  form.append("image", new Blob([data], { type: image.mimeType }), `image.${image.mimeType.split("/")[1]}`);
  return { path: "images/edits", body: form };
}

export function normalizeImages(result) {
  const content = (Array.isArray(result?.data) ? result.data : []).map((item) => {
    const part = { type: "image", mimeType: "image/png", data: item?.b64_json };
    if (isImagePart(part)) return part;
    if (typeof item?.url === "string") {
      try {
        const url = new URL(item.url);
        if (url.protocol === "https:" && !url.username && !url.password) {
          return { type: "image", url: url.href };
        }
      } catch {}
    }
    throw runtimeError("PROVIDER_ERROR", "供应商未返回有效图像。");
  });
  if (!content.length) throw runtimeError("PROVIDER_ERROR", "供应商未返回图像。");
  return { id: crypto.randomUUID(), content };
}
