import { ChatAnthropic } from "@langchain/anthropic";
import { tool } from "@langchain/core/tools";
import { AzureChatOpenAI, ChatOpenAI, OpenAIEmbeddings } from "@langchain/openai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { accepts } from "./rules.js";
import { harness, metrics, sse, type Harness } from "./support.js";

/** LangChain's own packages, with the network replaced. */

const chatUsage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 } };
const chat = (message: object = { role: "assistant", content: "SECRET" }) => Response.json({ id: "1", object: "chat.completion", created: 1, model: "gpt-6-sol", choices: [{ index: 0, finish_reason: "stop", message }], usage: chatUsage });
const chatStream = () => sse([
  { data: { id: "1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", choices: [{ index: 0, delta: { role: "assistant", content: "SECRET" }, finish_reason: null }] } },
  { data: { id: "1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] } },
  { data: { id: "1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", choices: [], usage: chatUsage } }, { data: "[DONE]" },
]);
const response = () => Response.json({ id: "resp_1", object: "response", created_at: 1, status: "completed", model: "gpt-6-sol", output: [{ type: "message", id: "m", role: "assistant", status: "completed", content: [{ type: "output_text", text: "SECRET", annotations: [] }] }], usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: { cached_tokens: 40 }, output_tokens_details: { reasoning_tokens: 0 } } });
const usage = { input_tokens: 60, cache_read_input_tokens: 40, cache_creation_input_tokens: 7, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 7 }, output_tokens: 20 };
const message = () => Response.json({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "SECRET" }], stop_reason: "end_turn", usage });
const messageStream = () => sse([
  { event: "message_start", data: { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } } },
  { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
  { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "SECRET" } } },
  { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
  { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } } },
  { event: "message_stop", data: { type: "message_stop" } },
]);

const net = (answer: () => Response) => (async () => answer()) as unknown as typeof fetch;
const openai = (answer: () => Response, over: object = {}, baseURL?: string) => new ChatOpenAI({ apiKey: "k", model: "gpt-6-sol", useResponsesApi: false, maxRetries: 0, configuration: { fetch: net(answer), ...(baseURL ? { baseURL } : {}) }, ...over });
const anthropic = (answer: () => Response) => new ChatAnthropic({ apiKey: "k", model: "claude-opus-5-5", maxRetries: 0, clientOptions: { fetch: net(answer) } });
const weather = tool(async () => "SECRET", { name: "weather", description: "x", schema: z.object({ city: z.string() }) });

async function recorded(h: Harness) {
  await h.sdk.flush();
  expect(h.requests.map((r) => r.body).join()).not.toMatch(/SECRET/);
  expect(h.problems).toEqual([]);
  for (const e of h.events) expect(accepts(e), JSON.stringify(e)).toEqual([]);
  return h.usage().map((e) => ({ provider: e.provider, model: e.model_id, status: e.usage_status, platform: e.conditions?.platform, ...metrics(e) }));
}
const gpt = { provider: "openai", model: "gpt-6-sol", status: "complete", platform: "first_party", input_uncached_tokens: 60, input_cache_read_tokens: 40, output_tokens: 20 };
const claude = { provider: "anthropic", model: "claude-opus-5-5", status: "complete", platform: "first_party", input_uncached_tokens: 60, input_cache_read_tokens: 40, input_cache_write_1h_tokens: 7, output_tokens: 20 };

describe("wrapLangChain with ChatOpenAI", () => {
  it("records chat completions, once each, and gives back the same model", async () => {
    const h = harness();
    const model = openai(() => chat());
    expect(h.sdk.wrapLangChain(model)).toBe(model);
    expect(h.sdk.wrapLangChain(model)).toBe(model);
    expect((await model.invoke("SECRET")).content).toBe("SECRET");
    await model.batch(["a", "b"]);
    expect(await recorded(h)).toEqual([gpt, gpt, gpt]);
  });
  it("records streams", async () => {
    const h = harness();
    let text = "";
    for await (const c of await h.sdk.wrapLangChain(openai(chatStream)).stream("SECRET")) text += c.content as string;
    expect(text).toBe("SECRET");
    expect(await recorded(h)).toEqual([gpt]);
  });
  it("records the Responses API", async () => {
    const h = harness();
    await h.sdk.wrapLangChain(openai(response, { useResponsesApi: true })).invoke("SECRET");
    expect(await recorded(h)).toEqual([gpt]);
  });
  it("records the new models that bindTools, withConfig and withStructuredOutput make", async () => {
    const h = harness();
    const model = h.sdk.wrapLangChain(openai(() => chat()));
    await model.bindTools([weather]).invoke("SECRET");
    await model.withConfig({ stop: ["x"] }).withConfig({ stop: ["y"] }).invoke("SECRET");
    const json = h.sdk.wrapLangChain(openai(() => chat({ role: "assistant", content: '{"city":"SECRET"}' })));
    expect(await json.withStructuredOutput(z.object({ city: z.string() })).invoke("SECRET")).toEqual({ city: "SECRET" });
    expect(await recorded(h)).toEqual([gpt, gpt, gpt]);
  });
  it("records a model that was used before it was wrapped, from then on", async () => {
    const h = harness();
    const model = openai(() => chat());
    await model.invoke("SECRET");
    await h.sdk.wrapLangChain(model).invoke("SECRET");
    expect(await recorded(h)).toEqual([gpt]);
  });
  it("records embeddings, and Azure without a list price", async () => {
    const h = harness();
    const e = h.sdk.wrapLangChain(new OpenAIEmbeddings({ apiKey: "k", model: "text-embedding-3-small", configuration: { fetch: net(() => Response.json({ object: "list", model: "text-embedding-3-small", data: [{ object: "embedding", index: 0, embedding: [1] }], usage: { prompt_tokens: 5, total_tokens: 5 } })) } }));
    await e.embedQuery("SECRET");
    const azure = h.sdk.wrapLangChain(new AzureChatOpenAI({ model: "gpt-6-sol", useResponsesApi: false, azureOpenAIApiKey: "k", azureOpenAIEndpoint: "https://x.openai.azure.com", azureOpenAIApiDeploymentName: "d", azureOpenAIApiVersion: "2025-01-01", configuration: { fetch: net(() => chat()) } }));
    await azure.invoke("SECRET");
    await azure.bindTools([weather]).invoke("SECRET");
    expect(await recorded(h)).toEqual([{ provider: "openai", model: "text-embedding-3-small", status: "complete", platform: "first_party", input_uncached_tokens: 5 }, { ...gpt, platform: "other" }, { ...gpt, platform: "other" }]);
  });
  it("records another service under its own name", async () => {
    const h = harness();
    await h.sdk.wrapLangChain(openai(() => chat(), {}, "https://api.deepseek.com"), { service: "deepseek" }).bindTools([weather]).invoke("SECRET");
    expect(await recorded(h)).toMatchObject([{ provider: "deepseek", input_uncached_tokens: 60, input_cache_read_tokens: 40, output_tokens: 20 }]);
  });
  it("keeps the customer of each call, and the application's own error", async () => {
    const h = harness();
    const model = h.sdk.wrapLangChain(openai(() => chat()));
    await Promise.all(["a", "b"].map((accountId) => h.sdk.withContext({ accountId }, () => model.invoke("SECRET"))));
    await h.sdk.flush();
    expect(h.usage().map((e) => e.account_id).sort()).toEqual(["a", "b"]);
    const failing = h.sdk.wrapLangChain(openai(() => Response.json({ error: { message: "no" } }, { status: 401 })));
    await expect(failing.invoke("SECRET")).rejects.toThrow(/no/);
    expect(await recorded(h)).toHaveLength(2);
  });
});

describe("wrapLangChain with ChatAnthropic", () => {
  it("records calls, streams and the models bindTools makes, with cache writes apart", async () => {
    const h = harness();
    const model = h.sdk.wrapLangChain(anthropic(message));
    await model.invoke("SECRET");
    await model.bindTools([weather]).invoke("SECRET");
    let text = "";
    for await (const c of await h.sdk.wrapLangChain(anthropic(messageStream)).bindTools([weather]).stream("SECRET")) text += c.text;
    expect(text).toBe("SECRET");
    expect(await recorded(h)).toEqual([claude, claude, claude]);
  });
});

describe("wrapLangChain with something else", () => {
  it("says so, and leaves it as it is", async () => {
    const h = harness();
    class ChatOther extends ChatOpenAI { static override lc_name() { return "ChatOther"; } }
    const other = new ChatOther({ apiKey: "k", model: "x", useResponsesApi: false, configuration: { fetch: net(() => chat()) } });
    expect(h.sdk.wrapLangChain(other)).toBe(other);
    h.sdk.wrapLangChain({});
    expect(h.problems.map((p) => p.code)).toContain("adapter_unsupported");
    expect((await other.invoke("SECRET")).content).toBe("SECRET");
    await h.sdk.flush();
    expect(h.usage()).toEqual([]);
  });
  it("reports a second AtomicUnit client", async () => {
    const [h, second] = [harness(), harness()];
    const model = h.sdk.wrapLangChain(openai(() => chat()));
    second.sdk.wrapLangChain(model);
    await model.invoke("SECRET");
    await second.sdk.flush();
    expect(second.problems.map((p) => p.code)).toEqual(["already_wrapped"]);
    expect(second.usage()).toEqual([]);
    expect(await recorded(h)).toEqual([gpt]);
  });
});
