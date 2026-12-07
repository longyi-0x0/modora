import { isImagePart } from "../content.js";
import { runtimeError } from "../model-resolver.js";

export function responsesRequest(options, model, streaming) {
  const payload = {
    model: model.id,
    input: [{ role: "user", content: options.input.map((part) => part.type === "text"
      ? { type: "input_text", text: part.text }
      : { type: "input_image", image_url: `data:${part.mimeType};base64,${part.data}`, detail: "auto" }) }],
    max_output_tokens: options.maxOutputTokens, store: false, stream: streaming
  };
  if (options.outputModalities.includes("image")) {
    payload.tools = [{ type: "image_generation", output_format: "png", ...(options.size && { size: options.size }) }];
    if (options.outputModalities.length === 1) payload.tool_choice = { type: "image_generation" };
  }
  return { path: "responses", contentType: "application/json", body: JSON.stringify(payload) };
}

export function openAiOutputItem(item) {
  if (item?.type === "image_generation_call") {
    if (item.status && item.status !== "completed") return [];
    const image = { type: "image", mimeType: "image/png", data: item.result };
    if (!isImagePart(image)) throw runtimeError("PROVIDER_ERROR", "OpenAI 返回了无效图像。");
    return [image];
  }
  if (item?.type !== "message") return [];
  return (item.content ?? []).flatMap((part) => {
    const text = part.type === "output_text" ? part.text : part.type === "refusal" ? part.refusal : undefined;
    return typeof text === "string" && text ? [{ type: "text", text }] : [];
  });
}

export function normalizeResponses(body) {
  if (body?.status === "failed" || body?.error) {
    throw runtimeError("PROVIDER_ERROR", "OpenAI Responses 请求失败。");
  }
  const content = (body?.output ?? []).flatMap(openAiOutputItem);
  const blocked = body?.incomplete_details?.reason === "content_filter" ||
    body?.output?.some((item) => item.type === "message" && item.content?.some((part) => part.type === "refusal"));
  const finishReason = blocked ? "content_filter" : body?.incomplete_details?.reason === "max_output_tokens" ? "length" :
    body?.status === "completed" ? "stop" : "other";
  return { id: body?.id, content, finishReason };
}
