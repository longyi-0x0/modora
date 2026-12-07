import { isImagePart } from "../content.js";
import { runtimeError } from "../model-resolver.js";

const aspectRatios = { "1024x1024": "1:1", "1024x1536": "2:3", "1536x1024": "3:2" };
const filtered = new Set(["SAFETY", "IMAGE_SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_PROHIBITED_CONTENT", "SPII", "RECITATION", "IMAGE_RECITATION"]);

export function geminiRequest(options, model, streaming) {
  const id = model.id.replace(/^models\//, "");
  if (!id) throw runtimeError("INVALID_INPUT", "请输入有效的 Gemini 模型 ID。");
  const generationConfig = { maxOutputTokens: options.maxOutputTokens };
  if (options.outputModalities.includes("image")) {
    generationConfig.responseModalities = options.outputModalities.map((type) => type.toUpperCase());
    if (aspectRatios[options.size]) generationConfig.imageConfig = { aspectRatio: aspectRatios[options.size] };
  }
  const body = {
    contents: [{ role: "user", parts: options.input.map((part) => part.type === "text"
      ? { text: part.text } : { inlineData: { mimeType: part.mimeType, data: part.data } }) }],
    generationConfig
  };
  return {
    path: `models/${encodeURIComponent(id)}:${streaming ? "streamGenerateContent" : "generateContent"}`,
    contentType: "application/json", body: JSON.stringify(body)
  };
}

export function normalizeGemini(body) {
  const candidate = body?.candidates?.[0];
  const content = [];
  for (const part of candidate?.content?.parts ?? []) {
    if (part.thought) continue;
    if (typeof part.text === "string" && part.text) content.push({ type: "text", text: part.text });
    if (part.inlineData) {
      const image = { type: "image", mimeType: part.inlineData.mimeType, data: part.inlineData.data };
      if (!isImagePart(image)) throw runtimeError("PROVIDER_ERROR", "Gemini 返回了无效图像。");
      content.push(image);
    }
  }
  const reason = candidate?.finishReason;
  const finishReason = body?.promptFeedback?.blockReason || filtered.has(reason) ? "content_filter" :
    reason === "MAX_TOKENS" ? "length" : reason === "STOP" ? "stop" :
      reason && reason !== "FINISH_REASON_UNSPECIFIED" ? "other" : undefined;
  return { id: body?.responseId, content, finishReason };
}
