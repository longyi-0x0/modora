import { generationResult } from "./content.js";
import { normalizeGemini } from "./adapters/gemini.js";
import { normalizeResponses, openAiOutputItem } from "./adapters/openai-responses.js";
import { runtimeError } from "./model-resolver.js";
import { GEMINI } from "./protocols.js";

export async function streamGeneration(response, apiType, modalities, onChunk) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  const content = [];
  let id;
  let finishReason;
  let final;
  let buffer = "";
  const emit = onChunk || ((chunk) => chunks.push(chunk));
  async function emitPart(part) {
    if (!modalities.includes(part.type)) return;
    if (part.type === "text") {
      const last = content.at(-1);
      if (last?.type === "text") last.text += part.text;
      else content.push({ ...part });
      await emit({ type: "text_delta", text: part.text });
    } else {
      content.push(part);
      await emit({ type: "content_part", part });
    }
  }
  const textItems = new Set();
  async function handleEvent(event) {
    const value = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (!value || value === "[DONE]") return;
    const data = JSON.parse(value);
    if (data.error || ["error", "response.failed"].includes(data.type)) {
      throw runtimeError("PROVIDER_ERROR", "多模态生成流请求失败。");
    }
    if (apiType === GEMINI) {
      const result = normalizeGemini(data);
      id = result.id || id;
      finishReason = result.finishReason || finishReason;
      for (const part of result.content) await emitPart(part);
      if (finishReason) final = { id, content, finishReason };
      return;
    }
    if (["response.output_text.delta", "response.refusal.delta"].includes(data.type) && typeof data.delta === "string") {
      textItems.add(data.output_index);
      await emitPart({ type: "text", text: data.delta });
    }
    if (data.type === "response.output_item.done" && !textItems.has(data.output_index)) {
      for (const part of openAiOutputItem(data.item)) await emitPart(part);
    }
    if (["response.completed", "response.incomplete"].includes(data.type)) final = normalizeResponses(data.response);
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      for (const event of events) {
        await handleEvent(event);
        if (final && apiType !== GEMINI) break;
      }
      if (final && apiType !== GEMINI) break;
      if (done) {
        if (buffer.trim()) await handleEvent(buffer);
        break;
      }
    }
    if (!final) throw runtimeError("PROVIDER_ERROR", "多模态生成流意外中断。", true);
    const complete = { type: "done", response: generationResult(final, modalities) };
    await emit(complete);
    return onChunk ? undefined : { chunks };
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
