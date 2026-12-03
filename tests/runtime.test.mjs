import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { resolve } from "node:path";

const src = (...parts) => resolve("src", ...parts);

function load(path) {
  const context = {
    console,
    structuredClone,
    crypto: { randomUUID: () => "test-id" }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path, "utf8"), context);
  return context;
}

test("resolveModel supports default slot and direct reference", () => {
  const { ModoraRuntime } = load(src("runtime", "model-resolver.js"));
  const config = {
    providers: [
      {
        id: "p",
        name: "P",
        enabled: true,
        models: [
          {
            id: "m",
            name: "M",
            url: "https://example.com/v1",
            enabled: true,
            toolCalling: true,
            vision: false
          }
        ]
      }
    ],
    slots: {
      default: { providerId: "p", modelId: "m" },
      low: null,
      medium: null,
      high: null,
      xhigh: null
    }
  };

  assert.equal(ModoraRuntime.resolveModel(config).model.id, "m");
  assert.equal(
    ModoraRuntime.resolveModel(config, { providerId: "p", modelId: "m" }).provider.id,
    "p"
  );
  assert.throws(
    () => ModoraRuntime.resolveModel(config, "low"),
    (error) => error.code === "MODEL_SLOT_NOT_CONFIGURED"
  );
});

test("publicProviders hides secrets and endpoints", () => {
  const { ModoraRuntime } = load(src("runtime", "model-resolver.js"));
  const listed = ModoraRuntime.publicProviders({
    providers: [
      {
        id: "p",
        name: "P",
        vendor: "customendpoint",
        apiType: "chat-completions",
        enabled: true,
        models: [
          {
            id: "m",
            name: "M",
            url: "https://secret.example/v1",
            enabled: true,
            toolCalling: true,
            vision: false,
            maxInputTokens: 1000
          }
        ]
      }
    ]
  });

  assert.equal(
    JSON.stringify(listed),
    JSON.stringify([
      {
        id: "p",
        name: "P",
        vendor: "customendpoint",
        apiType: "chat-completions",
        models: [
          {
            id: "m",
            name: "M",
            toolCalling: true,
            vision: false,
            maxInputTokens: 1000
          }
        ]
      }
    ])
  );
  assert.equal(JSON.stringify(listed).includes("secret.example"), false);
});

test("openai adapter normalizes tool calls", () => {
  const { ModoraOpenAI } = load(src("adapters", "openai-chat-completions.js"));
  const response = ModoraOpenAI.normalizeOpenAi({
    id: "chatcmpl-1",
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [
            {
              id: "call_1",
              function: { name: "create_node", arguments: "{\"name\":\"A\"}" }
            }
          ]
        }
      }
    ],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
  });

  assert.equal(response.finishReason, "tool_calls");
  assert.equal(
    JSON.stringify(response.message.toolCalls[0]),
    JSON.stringify({
      id: "call_1",
      name: "create_node",
      arguments: { name: "A" }
    })
  );
  assert.equal(response.usage.totalTokens, 5);
});

test("anthropic adapter maps system and tool results", () => {
  const { ModoraAnthropic } = load(src("adapters", "anthropic-messages.js"));
  const payload = ModoraAnthropic.anthropicPayload(
    {
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
        { role: "tool", toolCallId: "t1", name: "x", content: "ok" }
      ],
      maxOutputTokens: 128
    },
    { id: "claude" }
  );

  assert.equal(payload.system, "sys");
  assert.equal(payload.model, "claude");
  assert.equal(payload.messages[1].content[0].type, "tool_result");
});
