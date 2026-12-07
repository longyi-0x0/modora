import { runtimeError } from "./model-resolver.js";

const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const maxImageData = 14 * 1024 * 1024;

export function isImagePart(part) {
  if (part?.type !== "image" || !imageTypes.has(part.mimeType)) return false;
  if (typeof part.data !== "string" || !part.data.length || part.data.length > maxImageData) return false;
  return part.data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(part.data);
}

export function validateChatParts(messages) {
  let imageData = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(message?.content)) continue;
    if (message.role !== "user" || !message.content.length) {
      throw runtimeError("INVALID_INPUT", "内容块仅用于非空的 user 消息。");
    }
    for (const part of message.content) {
      if (part?.type === "text" && typeof part.text === "string") continue;
      if (!isImagePart(part)) throw runtimeError("INVALID_INPUT", "请提供带有效 MIME 类型的 Base64 图像。");
      imageData += part.data.length;
      if (imageData > maxImageData) throw runtimeError("INVALID_INPUT", "图像输入超出大小限制。");
    }
  }
  return imageData > 0;
}

export function generationOptions(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw runtimeError("INVALID_INPUT", "请提供生成参数。");
  }
  const { input, outputModalities = ["text"], maxOutputTokens } = options;
  if (!Array.isArray(outputModalities) || !outputModalities.length || outputModalities.length > 2 ||
      [...outputModalities].some((part) => part !== "text" && part !== "image") ||
      new Set(outputModalities).size !== outputModalities.length) {
    throw runtimeError("INVALID_INPUT", "请选择文字、图片或图文混合输出。");
  }
  if (maxOutputTokens !== undefined && (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1)) {
    throw runtimeError("INVALID_INPUT", "maxOutputTokens 必须是正整数。");
  }
  const parts = typeof input === "string" ? [{ type: "text", text: input }] : input;
  if (!Array.isArray(parts)) {
    throw runtimeError("INVALID_INPUT", "请提供文字或图像输入。");
  }
  const hasImage = validateChatParts([{ role: "user", content: parts }]);
  if (!hasImage && !parts.some((part) => part.text.trim())) {
    throw runtimeError("INVALID_INPUT", "请提供文字或图像输入。");
  }
  const content = parts.map((part) => part.type === "image"
    ? { type: "image", mimeType: part.mimeType, data: part.data } : { type: "text", text: part.text });
  return { ...options, input: content, outputModalities, hasImage };
}

export function imageOptions(options = {}) {
  const { prompt, size, image } = options ?? {};
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw runtimeError("INVALID_INPUT", "请输入图像生成提示词。");
  }
  if (size !== undefined && !["auto", "1024x1024", "1024x1536", "1536x1024"].includes(size)) {
    throw runtimeError("INVALID_INPUT", "不支持此图片尺寸。");
  }
  if (image !== undefined && (!isImagePart(image) || image.mimeType === "image/gif")) {
    throw runtimeError("INVALID_INPUT", "图片编辑需要 PNG、JPEG 或 WebP 格式的 Base64 图像。");
  }
  return options;
}

export function generationResult(result, outputModalities) {
  const content = result.content.filter((part) => outputModalities.includes(part.type));
  if (!content.length && result.finishReason !== "content_filter") {
    throw runtimeError("PROVIDER_ERROR", "供应商未返回所请求类型的内容。");
  }
  return { ...result, id: result.id || crypto.randomUUID(), finishReason: result.finishReason || "stop", content };
}
