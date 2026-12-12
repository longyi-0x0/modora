const counts = ["inputTokens", "outputTokens", "cachedInputTokens", "cacheWriteTokens", "reasoningTokens",
  "inputImages", "outputImages", "webSearches", "webFetches"];
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const label = value => typeof value === "string" && /^[\p{L}\p{N} ._:/()@+-]{1,160}$/u.test(value) ? value : undefined;

function applyUsage(row, data, { apiType, streaming }) {
  const reply = data.response ?? data.message ?? data;
  const usage = reply.usage ?? data.usage ?? {};
  const metadata = data.usageMetadata ?? {};
  const tools = usage.server_tool_use ?? {};
  const nativeCalls = data.choices?.[0]?.message?.server_tool_calls ?? data.choices?.[0]?.delta?.server_tool_calls;
  if (Array.isArray(nativeCalls)) {
    const calls = nativeCalls.flatMap(step => step.calls ?? []);
    row.webSearches = calls.filter(call => call.type === "deepseek_web_search").length;
    row.webFetches = calls.filter(call => call.type === "deepseek_read_url").length;
  }
  const value = {
    inputTokens: usage.prompt_tokens ?? usage.input_tokens ?? metadata.promptTokenCount,
    outputTokens: usage.completion_tokens ?? usage.output_tokens ?? metadata.candidatesTokenCount,
    cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ??
      usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens ?? metadata.cachedContentTokenCount,
    cacheWriteTokens: usage.prompt_tokens_details?.cache_write_tokens ?? usage.input_tokens_details?.cache_write_tokens ??
      usage.cache_creation_input_tokens,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens ??
      metadata.thoughtsTokenCount,
    webSearches: tools.web_search_requests,
    webFetches: tools.web_fetch_requests,
  };
  for (const key of counts) if (validCount(value[key])) row[key] = value[key];
  if (apiType === "anthropic-messages" && validCount(usage.input_tokens)) {
    row.inputTokens = usage.input_tokens + (row.cachedInputTokens ?? 0) + (row.cacheWriteTokens ?? 0);
  }
  if (apiType === "gemini-generate-content" && validCount(metadata.candidatesTokenCount)) {
    row.outputTokens = metadata.candidatesTokenCount + (row.reasoningTokens ?? 0);
  }
  const finish = data.choices?.[0]?.finish_reason ?? data.delta?.stop_reason ?? data.stop_reason ??
    data.candidates?.[0]?.finishReason ?? reply.incomplete_details?.reason;
  row.finishReason ??= label(finish);
  row.responseId ??= label(reply.id ?? data.responseId);
  row.upstreamProvider ??= label(data.provider ?? reply.provider);
  row.responseModel ??= label(reply.model ?? data.modelVersion);
  if (apiType === "openai-images" && Array.isArray(data.data)) row.outputImages = data.data.length;
  if (Array.isArray(reply.output)) {
    row.outputImages = reply.output.filter(part => part.type === "image_generation_call" && part.result).length;
    row.webSearches ??= reply.output.filter(part => part.type === "web_search_call" && part.status === "completed").length;
  }
  if (apiType === "gemini-generate-content") {
    const images = data.candidates?.flatMap(candidate => candidate.content?.parts ?? [])
      .filter(part => part.inlineData?.mimeType?.startsWith("image/")).length ?? 0;
    if (images) row.outputImages = streaming ? (row.outputImages ?? 0) + images : images;
  }
  if (streaming && row.firstTextMs === undefined) {
    const text = data.choices?.[0]?.delta?.content ??
      (data.type === "response.output_text.delta" ? data.delta : data.delta?.text ?? data.content_block?.text) ??
      data.candidates?.[0]?.content?.parts?.find(part => !part.thought && part.text)?.text;
    if (typeof text === "string" && text) row.firstTextMs = Date.now() - row.startedAt;
  }
}

export function watchProviderResponse(response, row, options) {
  row.httpStatus = response.status;
  row.upstreamRequestId = label(response.headers.get("x-request-id") ?? response.headers.get("request-id"));
  if (!response.ok) return response;
  const capture = value => {
    if (!value || typeof value !== "object") return;
    try { applyUsage(row, value, options); } catch { /* Telemetry must tolerate unexpected provider fields. */ }
  };
  if (!options.streaming) {
    const read = response.json.bind(response);
    response.json = async () => {
      const value = await read();
      capture(value);
      row.status = value?.error ? "failed" : "completed";
      row.durationMs = Date.now() - row.startedAt;
      return value;
    };
    return response;
  }
  const decoder = new TextDecoder();
  let buffer = "";
  function observe(text) {
    const frames = (buffer + text).split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const value = frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart()).join("\n");
      if (!value || value === "[DONE]") continue;
      let parsed;
      try { parsed = JSON.parse(value); } catch { continue; }
      capture(parsed);
    }
  }
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      observe(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
    flush() { observe(decoder.decode() + "\n\n"); },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
