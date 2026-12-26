import Latest from "openai";
import V5 from "openai-5";
import V6 from "openai-6";
import V779 from "openai-7-79";
import { describe, expect, it } from "vitest";
import { harness, metrics, sse } from "./support.js";

const versions = { "5": V5, "6": V6, "7.79": V779, latest: Latest } as unknown as Record<string, typeof Latest>;
const chatUsage = { prompt_tokens: 12_000, completion_tokens: 500, total_tokens: 12_500, prompt_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 3_000 }, completion_tokens_details: { reasoning_tokens: 200 } };
const chat = { id: "c1", object: "chat.completion", created: 1, model: "gpt-6-sol", service_tier: "default", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "SECRET" } }], usage: chatUsage };
// The worked example in OpenAI's prompt caching guide.
const responseUsage = { input_tokens: 12_000, output_tokens: 500, total_tokens: 12_500, input_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 7_000, cache_write_tokens_details: { ttl_30m_tokens: 3_000, ttl_12h_tokens: 4_000 } }, output_tokens_details: { reasoning_tokens: 100 } };
const response = (over: object = {}) => ({
  id: "r1", object: "response", created_at: 1, status: "completed", model: "gpt-6-sol", service_tier: "fast", tools: [{ type: "web_search" }], usage: responseUsage,
  output: [
    { type: "web_search_call", id: "w1", status: "completed", action: { type: "search", query: "SECRET" } },
    { type: "web_search_call", id: "w2", status: "completed", action: { type: "open_page", url: "https://x.test" } },
    { type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "hello", annotations: [] }] },
  ], ...over,
});
const chunk = (over: object) => ({ data: { id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-6-sol", service_tier: "default", choices: [{ index: 0, delta: { content: "a" }, finish_reason: null }], ...over } });
const chunks = (withUsage: boolean) => [chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "a" }, finish_reason: null }] }), chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }), ...(withUsage ? [chunk({ choices: [], usage: chatUsage })] : []), { data: "[DONE]" }];
const messages = [{ role: "user" as const, content: "SECRET" }];

describe.each(Object.entries(versions))("openai %s", (_name, OpenAI) => {
  const setup = (respond: () => Response) => {
    const h = harness();
    const client = h.sdk.wrapOpenAI(new OpenAI({ apiKey: "sk-test", fetch: (async () => respond()) as typeof fetch }));
    return { ...h, client };
  };

  it("subtracts cached and cache-write tokens from the input of a chat completion", async () => {
    const s = setup(() => Response.json(chat));
    const res = await s.client.chat.completions.create({ model: "gpt-6-sol", messages });
    expect(res.choices[0]!.message.content).toBe("SECRET");
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([{ provider: "openai", model_id: "gpt-6-sol", usage_status: "complete", conditions: { service_tier: "default", platform: "first_party" } }]);
    expect(metrics(s.usage()[0])).toEqual({ input_uncached_tokens: 5_000, input_cache_read_tokens: 4_000, input_cache_write_30m_tokens: 3_000, output_tokens: 500 });
    expect(s.requests[0]!.body).not.toMatch(/SECRET/);
  });

  it("splits Responses API cache writes by lifetime and counts only billed searches", async () => {
    const s = setup(() => Response.json(response()));
    const res = await s.client.responses.create({ model: "gpt-6-sol", input: "SECRET" });
    expect(res.output_text).toBe("hello");
    await s.sdk.flush();
    expect(s.usage()[0]!.conditions?.service_tier).toBe("fast");
    expect(metrics(s.usage()[0])).toEqual({
      input_uncached_tokens: 1_000, input_cache_read_tokens: 4_000, input_cache_write_30m_tokens: 3_000, input_cache_write_12h_tokens: 4_000, output_tokens: 500, web_search_requests: 1,
    });
  });

  it("records a chat stream once when the app asked for usage", async () => {
    const s = setup(() => sse(chunks(true)));
    let n = 0;
    for await (const _ of await s.client.chat.completions.create({ model: "gpt-6-sol", messages, stream: true, stream_options: { include_usage: true } })) n++;
    expect(n).toBe(3);
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
    expect(metrics(s.usage()[0]).output_tokens).toBe(500);
  });

  it("says why a chat stream has no usage, instead of changing the request", async () => {
    const s = setup(() => sse(chunks(false)));
    for await (const _ of await s.client.chat.completions.create({ model: "gpt-6-sol", messages, stream: true })) void _;
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([{ usage_status: "unknown", usage_status_reason: "include_usage_not_set", usage: [] }]);
  });

  it("records a Responses stream once", async () => {
    const s = setup(() => sse([
      { event: "response.created", data: { type: "response.created", sequence_number: 0, response: response({ usage: null, status: "in_progress", output: [] }) } },
      { event: "response.completed", data: { type: "response.completed", sequence_number: 1, response: response() } },
    ]));
    for await (const _ of await s.client.responses.create({ model: "gpt-6-sol", input: "x", stream: true })) void _;
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
    expect(metrics(s.usage()[0])).toMatchObject({ output_tokens: 500, web_search_requests: 1 });
  });

  // Up to 7.79 tee() reads through the stream's `iterator` and a loop through two places; from 7.80 nothing uses `iterator`.
  it("records a chat stream once however the app reads it", async () => {
    const params = { model: "gpt-6-sol", messages, stream: true as const, stream_options: { include_usage: true } };
    const split = setup(() => sse(chunks(true)));
    const [a, b] = (await split.client.chat.completions.create(params)).tee();
    const read = async (stream: AsyncIterable<unknown>) => { let n = 0; for await (const _ of stream) n++; return n; };
    expect(await Promise.all([read(a), read(b)])).toEqual([3, 3]);
    const converted = setup(() => sse(chunks(true)));
    const text = await new Response((await converted.client.chat.completions.create(params)).toReadableStream()).text();
    expect(text.trim().split("\n")).toHaveLength(3);
    const stopped = setup(() => sse(chunks(true)));
    for await (const _ of await stopped.client.chat.completions.create(params)) break;
    await Promise.all([split.sdk.flush(), converted.sdk.flush(), stopped.sdk.flush()]);
    for (const s of [split, converted]) {
      expect(s.usage()).toHaveLength(1);
      expect(metrics(s.usage()[0]).output_tokens).toBe(500);
    }
    expect(stopped.usage()).toMatchObject([{ usage_status: "unknown", usage_status_reason: "stream_interrupted", usage: [] }]);
  });

  it("records the chat stream() helper once", async () => {
    const s = setup(() => sse(chunks(true)));
    await s.client.chat.completions.stream({ model: "gpt-6-sol", messages, stream_options: { include_usage: true } }).finalChatCompletion();
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
  });

  it("records parse() and embeddings once, and flags unsupported endpoints", async () => {
    const s = setup(() => Response.json(chat));
    await s.client.chat.completions.parse({ model: "gpt-6-sol", messages });
    const e = setup(() => Response.json({ object: "list", model: "text-embedding-3-small", data: [{ object: "embedding", index: 0, embedding: [0.1] }], usage: { prompt_tokens: 9, total_tokens: 9 } }));
    await e.client.embeddings.create({ model: "text-embedding-3-small", input: "x", encoding_format: "float" });
    const g = setup(() => Response.json({ created: 1, data: [] }));
    await g.client.images.generate({ model: "gpt-image-2", prompt: "x" });
    await Promise.all([s.sdk.flush(), e.sdk.flush(), g.sdk.flush()]);
    expect(s.usage()).toHaveLength(1);
    expect(metrics(e.usage()[0])).toEqual({ input_uncached_tokens: 9 });
    expect(g.usage()).toMatchObject([{ model_id: "gpt-image-2", usage_status: "unknown", usage_status_reason: "unsupported_endpoint" }]);
  });

  it("reports a background response as unknown", async () => {
    const s = setup(() => Response.json(response({ status: "queued", usage: null, output: [] })));
    await s.client.responses.create({ model: "gpt-6-sol", input: "x", background: true });
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([{ usage_status: "unknown", usage_status_reason: "background_response" }]);
  });
});
