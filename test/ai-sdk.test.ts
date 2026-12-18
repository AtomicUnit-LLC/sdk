import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createGateway } from "@ai-sdk/gateway";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { createXai } from "@ai-sdk/xai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import * as ai7 from "ai";
import * as ai5 from "ai-5";
import * as ai6 from "ai-6";
import { createAnthropic as anthropic2 } from "ai-sdk-anthropic-2";
import { createAnthropic as anthropic3 } from "ai-sdk-anthropic-3";
import { createGoogleGenerativeAI as google2 } from "ai-sdk-google-2";
import { createGoogleGenerativeAI as google3 } from "ai-sdk-google-3";
import { createOpenAI as openai2 } from "ai-sdk-openai-2";
import { createOpenAI as openai3 } from "ai-sdk-openai-3";
import { describe, expect, it } from "vitest";
import { accepts } from "./rules.js";
import { harness, metrics, sse, type Harness } from "./support.js";

/** The real AI SDK and provider packages of versions 5, 6 and 7, with the network replaced. */

type Sdk = typeof ai7;
const versions = [
  ["5", ai5 as unknown as Sdk, openai2 as unknown as typeof createOpenAI, anthropic2 as unknown as typeof createAnthropic, google2 as unknown as typeof createGoogleGenerativeAI],
  ["6", ai6 as unknown as Sdk, openai3 as unknown as typeof createOpenAI, anthropic3 as unknown as typeof createAnthropic, google3 as unknown as typeof createGoogleGenerativeAI],
  ["7", ai7, createOpenAI, createAnthropic, createGoogleGenerativeAI],
] as const;

const answers = (...list: (() => Response)[]) => {
  let n = 0;
  return (async () => list[Math.min(n++, list.length - 1)]!()) as unknown as typeof fetch;
};
async function recorded(h: Harness) {
  await h.sdk.flush();
  expect(h.requests.map((r) => r.body).join()).not.toMatch(/SECRET/);
  expect(h.problems).toEqual([]);
  for (const e of h.events) expect(accepts(e), JSON.stringify(e)).toEqual([]);
  return h.events.map((e) => {
    if (e.event_type === "cost") return { provider: e.provider, model: e.model_id, cost: e.amount };
    if (e.event_type !== "usage") return e;
    return { provider: e.provider, model: e.model_id, status: e.usage_status, ...(e.usage_status_reason ? { reason: e.usage_status_reason } : {}), platform: e.conditions?.platform, ...metrics(e) };
  });
}

const chatUsage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 5 } };
const chat = (over: object = {}) => Response.json({ id: "1", object: "chat.completion", created: 1, model: "gpt-6-sol", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "SECRET" } }], usage: chatUsage, ...over });
const chatStream = (usage: object | null = chatUsage, opts = {}) => sse([
  { data: { id: "1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", choices: [{ index: 0, delta: { role: "assistant", content: "SECRET" }, finish_reason: null }] } },
  { data: { id: "1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] } },
  ...(usage ? [{ data: { id: "1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", choices: [], usage } }] : []), { data: "[DONE]" },
], opts);
const openaiFull = { provider: "openai", model: "gpt-6-sol", status: "complete", platform: "first_party", input_uncached_tokens: 60, input_cache_read_tokens: 40, output_tokens: 20 };

describe.each(versions)("AI SDK %s", (_v, sdk, openai, anthropic, google) => {
  it("records generateText and streamText with OpenAI", async () => {
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => chat(), () => chatStream()) }));
    expect((await sdk.generateText({ model: p.chat("gpt-6-sol"), prompt: "SECRET" })).text).toBe("SECRET");
    const s = sdk.streamText({ model: p.chat("gpt-6-sol"), prompt: "SECRET" });
    let text = "";
    for await (const t of s.textStream) text += t;
    expect(text).toBe("SECRET");
    expect(await recorded(h)).toEqual([openaiFull, openaiFull]);
  });

  it("records a model named as text, once the default provider is wrapped", async () => {
    const h = harness();
    const holder = globalThis as { AI_SDK_DEFAULT_PROVIDER?: unknown };
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => chat()) }));
    // A provider that takes model names as text, as the gateway does.
    holder.AI_SDK_DEFAULT_PROVIDER = { ...p, languageModel: (id: string) => p.chat(id) };
    try {
      await sdk.generateText({ model: "gpt-6-sol", prompt: "SECRET" });
      expect(await recorded(h)).toEqual([openaiFull]);
    } finally {
      delete holder.AI_SDK_DEFAULT_PROVIDER;
    }
  });

  it("counts the Responses API with web searches, called as a function", async () => {
    const body = {
      id: "r", object: "response", created_at: 1, status: "completed", model: "gpt-6-sol", service_tier: "default",
      usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: { cached_tokens: 40 }, output_tokens_details: { reasoning_tokens: 0 } },
      output: [
        { type: "web_search_call", id: "w1", status: "completed", action: { type: "search", query: "SECRET" } }, { type: "web_search_call", id: "w2", status: "completed", action: { type: "open_page", url: "https://x.test" } },
        { type: "message", id: "m", role: "assistant", status: "completed", content: [{ type: "output_text", text: "SECRET", annotations: [] }] },
      ],
    };
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => Response.json(body)) }));
    await sdk.generateText({ model: p("gpt-6-sol"), prompt: "SECRET", tools: { look: p.tools.webSearch({}) as never } });
    expect(await recorded(h)).toEqual([{ ...openaiFull, web_search_requests: 1 }]);
  });

  it("counts each step of a tool loop once", async () => {
    const call = chat({ choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: "f", arguments: "{}" } }] } }] });
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => call, () => chat()) }));
    const tool = sdk.tool({ inputSchema: sdk.jsonSchema({ type: "object", properties: {} }), execute: async () => "SECRET" } as never);
    const r = await sdk.generateText({ model: p.chat("gpt-6-sol"), prompt: "x", tools: { f: tool as never }, stopWhen: sdk.stepCountIs(3) });
    expect(r.text).toBe("SECRET");
    expect(await recorded(h)).toEqual([openaiFull, openaiFull]);
  });

  it("splits Anthropic's cache writes by lifetime, in answers and streams", async () => {
    const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 70, cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 20 }, server_tool_use: { web_search_requests: 2 } };
    const body = { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "SECRET" }], stop_reason: "end_turn", stop_sequence: null, usage };
    const events = [
      { type: "message_start", message: { ...body, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "SECRET" } }, { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }, { type: "message_stop" },
    ];
    const h = harness();
    const p = h.sdk.wrapAISDK(anthropic({ apiKey: "k", fetch: answers(() => Response.json(body), () => sse(events.map((data) => ({ event: data.type, data })))) }));
    await sdk.generateText({ model: p("claude-opus-5-5"), prompt: "SECRET" });
    await sdk.streamText({ model: p("claude-opus-5-5"), prompt: "SECRET" }).text;
    const full = { provider: "anthropic", model: "claude-opus-5-5", status: "complete", platform: "first_party", input_uncached_tokens: 10, input_cache_read_tokens: 300, input_cache_write_5m_tokens: 50, input_cache_write_1h_tokens: 20, output_tokens: 20, web_search_requests: 2 };
    expect(await recorded(h)).toEqual([full, full]);
  });

  it("counts Gemini's thinking and cached tokens", async () => {
    const body = { modelVersion: "gemini-3-pro", candidates: [{ content: { role: "model", parts: [{ text: "SECRET" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 30, candidatesTokenCount: 20, thoughtsTokenCount: 8, totalTokenCount: 128 } };
    const h = harness();
    const p = h.sdk.wrapAISDK(google({ apiKey: "k", fetch: answers(() => Response.json(body), () => sse([{ data: body }])) }));
    await sdk.generateText({ model: p("gemini-3-pro"), prompt: "SECRET" });
    await sdk.streamText({ model: p("gemini-3-pro"), prompt: "SECRET" }).text;
    const full = { provider: "google", model: "gemini-3-pro", status: "complete", platform: undefined, input_uncached_tokens: 70, input_cache_read_tokens: 30, output_tokens: 28 };
    expect(await recorded(h)).toEqual([full, full]);
  });

  it("counts embeddings, and shows pictures as a gap", async () => {
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => Response.json({ object: "list", model: "e", data: [{ index: 0, embedding: [1] }], usage: { prompt_tokens: 7, total_tokens: 7 } }), () => Response.json({ created: 1, data: [{ b64_json: "aGk=" }] })) }));
    const model = (p as unknown as { textEmbeddingModel(id: string): never }).textEmbeddingModel("text-embedding-3-small");
    await sdk.embed({ model, value: "SECRET" });
    const generateImage = (sdk as unknown as Record<string, (o: object) => Promise<unknown>>).generateImage ?? (sdk as unknown as Record<string, (o: object) => Promise<unknown>>).experimental_generateImage!;
    await generateImage({ model: p.image("gpt-image-1"), prompt: "SECRET" });
    expect(await recorded(h)).toEqual([
      { provider: "openai", model: "text-embedding-3-small", status: "complete", platform: "first_party", input_uncached_tokens: 7 }, { provider: "openai", model: "gpt-image-1", status: "unknown", reason: "unsupported_endpoint", platform: "first_party" },
    ]);
  });

  it("leaves errors as they are and records none, retries included", async () => {
    const refuse = () => Response.json({ error: { message: "no", type: "x" } }, { status: 429 });
    const run = async (p: ReturnType<typeof openai>) => sdk.generateText({ model: p.chat("m"), prompt: "x", maxRetries: 0 }).then(() => "ok", (e: Error) => `${e.name}: ${e.message}`);
    const h = harness();
    expect(await run(h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(refuse) })))).toBe(await run(openai({ apiKey: "k", fetch: answers(refuse) })));
    expect(await recorded(h)).toEqual([]);
  });

  it("records one when the first try failed and the second worked", async () => {
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => Response.json({ error: { message: "no" } }, { status: 500, headers: { "retry-after-ms": "1" } }), () => chat()) }));
    await sdk.generateText({ model: p.chat("m"), prompt: "x" });
    expect(await recorded(h)).toEqual([openaiFull]);
  });

  it("says a stream's cost isn't known when the app stops, or the connection breaks", async () => {
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => chatStream(), () => chatStream(chatUsage, { cutAfter: 1 })) }));
    const stop = new AbortController();
    const s = sdk.streamText({ model: p.chat("gpt-6-sol"), prompt: "x", abortSignal: stop.signal, onError: () => {} });
    const reader = s.textStream.getReader();
    await reader.read();
    stop.abort();
    await reader.cancel().catch(() => {});
    const cut = sdk.streamText({ model: p.chat("gpt-6-sol"), prompt: "x", onError: () => {} });
    // Broken off at the first word, the AI SDK throws; that stays so.
    await (async () => { for await (const _ of cut.fullStream) { /* read to the end */ } })().catch(() => {});
    const all = await recorded(h);
    expect(all).toHaveLength(2);
    for (const e of all) expect(e).toMatchObject({ provider: "openai", status: "unknown" });
  });

  it("counts a wrapped model in wrapped middleware once", async () => {
    const h = harness();
    const p = h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => chat(), () => chatStream()) }));
    const model = h.sdk.wrapAISDK(sdk.wrapLanguageModel({ model: p.chat("gpt-6-sol"), middleware: {} as never }));
    await sdk.generateText({ model, prompt: "x" });
    await sdk.streamText({ model, prompt: "x" }).text;
    expect(await recorded(h)).toEqual([openaiFull, openaiFull]);
  });

  it("works through a registry, and keeps the request's context in a stream read elsewhere", async () => {
    const h = harness();
    const registry = sdk.createProviderRegistry({ openai: h.sdk.wrapAISDK(openai({ apiKey: "k", fetch: answers(() => chatStream()) })) as never });
    const s = h.sdk.withContext({ accountId: "acct_1" }, () => sdk.streamText({ model: registry.languageModel("openai:gpt-6-sol") as never, prompt: "x" }));
    await h.sdk.withContext({ accountId: "acct_2" }, async () => void (await s.text));
    await h.sdk.flush();
    expect(h.events.map((e) => e.account_id)).toEqual(["acct_1"]);
  });
});

describe("providers in AI SDK 7", () => {
  const ask = async (h: Harness, model: object) => (await ai7.generateText({ model: model as never, prompt: "SECRET" })).text;

  it("takes the cost from AI Gateway, unless the owner's own key paid the provider", async () => {
    const answer = (gateway: object) => () => Response.json({
      content: [{ type: "text", text: "SECRET" }], finishReason: { unified: "stop", raw: "stop" }, warnings: [], providerMetadata: { gateway },
      usage: { inputTokens: { total: 100, noCache: 60, cacheRead: 40 }, outputTokens: { total: 20, text: 20 } },
    });
    const h = harness();
    const g = h.sdk.wrapAISDK(createGateway({ apiKey: "k", fetch: answers(
      answer({ cost: "0.0045405", marketCost: "0.0045405", routing: { attempts: [{ success: true, credentialType: "system" }] } }), answer({ cost: "0.0002", marketCost: "0.004", routing: { attempts: [{ success: true, credentialType: "byok" }] } }), answer({ cost: "0" }),
    ) }));
    const holder = globalThis as { AI_SDK_DEFAULT_PROVIDER?: unknown };
    holder.AI_SDK_DEFAULT_PROVIDER = g;
    try {
      // Named as text: the AI SDK asks the default provider for the model.
      expect((await ai7.generateText({ model: "anthropic/claude-opus-5-5", prompt: "SECRET" })).text).toBe("SECRET");
    } finally {
      delete holder.AI_SDK_DEFAULT_PROVIDER;
    }
    for (let i = 0; i < 2; i++) expect(await ask(h, g("anthropic/claude-opus-5-5"))).toBe("SECRET");
    const tokens = { provider: "vercel-ai-gateway", model: "anthropic/claude-opus-5-5", status: "complete", platform: undefined, input_uncached_tokens: 60, input_cache_read_tokens: 40, output_tokens: 20 };
    expect(await recorded(h)).toEqual([{ provider: "vercel-ai-gateway", model: "anthropic/claude-opus-5-5", cost: "0.0045405" }, tokens, tokens]);
  });

  it("takes the cost from OpenRouter and xAI", async () => {
    const h = harness();
    const or = h.sdk.wrapAISDK(createOpenRouter({ apiKey: "k", fetch: answers(() => chat({ provider: "x", usage: { ...chatUsage, cost: 0.0012 } })) }));
    await ask(h, or("openai/gpt-6-sol"));
    // Only a fee: the tokens instead.
    const fee = h.sdk.wrapAISDK(createOpenRouter({ apiKey: "k", fetch: answers(() => chat({ provider: "x", usage: { ...chatUsage, cost: 0.95, cost_details: { upstream_inference_cost: 19 } } })) }));
    await ask(h, fee("openai/gpt-6-sol"));
    const x = h.sdk.wrapAISDK(createXai({ apiKey: "k", fetch: answers(() => Response.json({
      id: "r", object: "response", created_at: 1, status: "completed", model: "grok-5", output: [{ type: "message", id: "m", role: "assistant", status: "completed", content: [{ type: "output_text", text: "SECRET", annotations: [] }] }],
      usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120, cost_in_usd_ticks: 37_756_000 },
    })) }));
    await ask(h, x("grok-5"));
    expect(await recorded(h)).toEqual([{ provider: "openrouter", model: "gpt-6-sol", cost: "0.0012" }, expect.objectContaining({ provider: "openrouter", status: "complete", output_tokens: 20 }), { provider: "xai", model: "grok-5", cost: "0.0037756" }]);
  });

  it("doesn't use list prices for other addresses, and leaves account numbers out", async () => {
    const h = harness();
    const azure = h.sdk.wrapAISDK(createAzure({ apiKey: "k", resourceName: "r", fetch: answers(() => chat()) }));
    await ask(h, azure.chat("my-deployment"));
    const proxy = h.sdk.wrapAISDK(createOpenAI({ apiKey: "k", baseURL: "https://proxy.test/v1", fetch: answers(() => chat()) }));
    await ask(h, proxy.chat("gpt-6-sol"));
    const bedrock = h.sdk.wrapAISDK(createAmazonBedrock({ apiKey: "k", region: "us-east-1", fetch: answers(() => Response.json({ output: { message: { role: "assistant", content: [{ text: "SECRET" }] } }, stopReason: "end_turn", metrics: { latencyMs: 1 }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 160, cacheReadInputTokens: 40, cacheWriteInputTokens: 0 } })) }));
    await ask(h, bedrock("arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-pro-v1:0"));
    const mistral = h.sdk.wrapAISDK(createMistral({ apiKey: "k", fetch: answers(() => chat({ model: "mistral-large-2512" })) }));
    await ask(h, mistral("mistral-large-latest"));
    expect(await recorded(h)).toEqual([
      { ...openaiFull, platform: "other" }, { ...openaiFull, platform: "other" },
      { provider: "aws-bedrock", model: "us.amazon.nova-pro-v1:0", status: "complete", platform: undefined, input_uncached_tokens: 100, input_cache_read_tokens: 40, output_tokens: 20 },
      expect.objectContaining({ provider: "mistral", model: "mistral-large-2512", status: "complete", output_tokens: 20 }),
    ]);
  });
});

describe("wrapAISDK", () => {
  it("gives the same stand-in twice, reports another client, and refuses what isn't a provider", () => {
    const h = harness();
    const p = createOpenAI({ apiKey: "k" });
    const w = h.sdk.wrapAISDK(p);
    expect(h.sdk.wrapAISDK(p)).toBe(w);
    expect(h.sdk.wrapAISDK(w)).toBe(w);
    expect(w.tools).toBe(p.tools);
    expect(w.chat("m").modelId).toBe("m");
    expect(h.problems).toEqual([]);
    const other = harness();
    expect(other.sdk.wrapAISDK(w)).toBe(w);
    expect(other.problems.map((x) => x.code)).toEqual(["already_wrapped"]);
    const no = {};
    expect(h.sdk.wrapAISDK(no)).toBe(no);
    expect(h.problems.map((x) => x.code)).toEqual(["adapter_unsupported"]);
  });

  it("gives back the provider itself when switched off", () => {
    const p = createOpenAI({ apiKey: "k" });
    expect(harness({ enabled: false }).sdk.wrapAISDK(p)).toBe(p);
  });
});
