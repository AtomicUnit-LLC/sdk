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

  it("records the calls of a copy made with withOptions()", async () => {
    const s = setup(() => Response.json(chat));
    await s.client.withOptions({ timeout: 5_000 }).chat.completions.create({ model: "gpt-6-sol", messages });
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([{ usage_status: "complete", conditions: { platform: "first_party" } }]);
  });

  it("says so when the provider's promise is one it can't follow, and leaves the answer alone", async () => {
    // As if a later version had renamed what the SDK follows.
    const s = setup(() => Response.json(chat));
    const completions = new OpenAI({ apiKey: "sk-test", fetch: (async () => Response.json(chat)) as typeof fetch }).chat.completions;
    const create = completions.create.bind(completions) as (...a: unknown[]) => object;
    const h = harness();
    const client = { baseURL: "https://api.openai.com/v1", chat: { completions: { create: (...a: unknown[]) => Object.assign(create(...a), { _thenUnwrap: undefined }) } } };
    h.sdk.wrapOpenAI(client);
    expect(await client.chat.completions.create({ model: "gpt-6-sol", messages })).toMatchObject({ id: "c1" });
    await h.sdk.flush();
    expect(h.events).toEqual([]);
    expect(h.problems.map((p) => p.code)).toEqual(["call_not_followed"]);
    expect(h.problems[0]!.message).not.toMatch(/SECRET/);
    await s.client.chat.completions.create({ model: "gpt-6-sol", messages });
    expect(s.problems).toEqual([]);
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
    await g.client.images.createVariation({ model: "dall-e-2", image: new File(["x"], "x.png") });
    await Promise.all([s.sdk.flush(), e.sdk.flush(), g.sdk.flush()]);
    expect(s.usage()).toHaveLength(1);
    expect(metrics(e.usage()[0])).toEqual({ input_uncached_tokens: 9 });
    expect(g.usage()).toMatchObject([{ model_id: "dall-e-2", usage_status: "unknown", usage_status_reason: "unsupported_endpoint" }]);
  });

  it("reports a background response as unknown", async () => {
    const s = setup(() => Response.json(response({ status: "queued", usage: null, output: [] })));
    await s.client.responses.create({ model: "gpt-6-sol", input: "x", background: true });
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([{ usage_status: "unknown", usage_status_reason: "background_response" }]);
  });

  const imageUsage = { input_tokens: 350, input_tokens_details: { image_tokens: 300, text_tokens: 50 }, output_tokens: 1_100, output_tokens_details: { image_tokens: 1_056, text_tokens: 44 }, total_tokens: 1_450 };
  const file = () => new File(["SECRET"], "a.mp3");

  it("records images with text and image tokens apart, streamed or not", async () => {
    const s = setup(() => Response.json({ created: 1, data: [{ b64_json: "SECRET" }], usage: imageUsage }));
    const res = await s.client.images.edit({ model: "gpt-image-2", prompt: "SECRET", image: new File(["x"], "x.png") });
    expect(res.data![0]!.b64_json).toBe("SECRET");
    const streamed = setup(() => sse([
      { event: "image_generation.partial_image", data: { type: "image_generation.partial_image", b64_json: "SECRET", partial_image_index: 0 } },
      { event: "image_generation.completed", data: { type: "image_generation.completed", b64_json: "SECRET", usage: imageUsage } },
    ]));
    for await (const _ of await streamed.client.images.generate({ model: "gpt-image-2", prompt: "SECRET", stream: true, partial_images: 1 })) void _;
    const old = setup(() => Response.json({ created: 1, data: [{ url: "https://x.test" }] }));
    await old.client.images.generate({ model: "dall-e-3", prompt: "SECRET" });
    await Promise.all([s, streamed, old].map((x) => x.sdk.flush()));
    for (const [x, operation] of [[s, "images.edit"], [streamed, "images.generate"]] as const) {
      expect(x.usage()).toMatchObject([{ model_id: "gpt-image-2", operation, usage_status: "complete", conditions: { platform: "first_party" } }]);
      expect(metrics(x.usage()[0])).toEqual({ input_uncached_tokens: 50, input_image_tokens: 300, output_tokens: 44, output_image_tokens: 1_056 });
      expect(x.requests[0]!.body).not.toMatch(/SECRET/);
    }
    expect(old.usage()).toMatchObject([{ model_id: "dall-e-3", usage_status: "unknown", usage_status_reason: "no_usage_in_response", usage: [] }]);
  });

  it("records the second model that writes an SVG apart", async () => {
    const s = setup(() => Response.json({ created: 1, data: [], model: "gpt-image-2.6-flare", usage: { input_tokens: 10, output_tokens: 20 }, svg_usage: { model: "gpt-6.2-sol", input_tokens: 100, output_tokens: 40, reasoning_tokens: 5, total_tokens: 140 } }));
    await s.client.images.generate({ model: "gpt-image-2.6-flare", prompt: "x" });
    await s.sdk.flush();
    expect(s.usage().map((e) => [e.model_id, e.operation, metrics(e)])).toEqual([
      ["gpt-image-2.6-flare", "images.generate", { input_uncached_tokens: 10, output_image_tokens: 20 }],
      ["gpt-6.2-sol", "images.generate:svg", { input_uncached_tokens: 100, output_tokens: 40 }],
    ]);
  });

  it("records transcription and translation by tokens or by length, as each is charged", async () => {
    const tokens = { type: "tokens", input_tokens: 120, input_token_details: { audio_tokens: 100, text_tokens: 20 }, output_tokens: 30, total_tokens: 150 };
    const transcribe = async (body: object | string, params: object) => {
      const s = setup(() => (typeof body === "string" ? new Response(body, { headers: { "content-type": "text/plain" } }) : Response.json(body)));
      await s.client.audio.transcriptions.create({ file: file(), ...params } as never);
      await s.sdk.flush();
      expect(s.usage()).toHaveLength(1);
      expect(s.requests[0]!.body).not.toMatch(/SECRET/);
      return s.usage()[0]!;
    };
    expect(metrics(await transcribe({ text: "SECRET", usage: tokens }, { model: "gpt-4o-transcribe" }))).toEqual({ input_uncached_tokens: 20, input_audio_tokens: 100, output_tokens: 30 });
    expect(metrics(await transcribe({ text: "SECRET", usage: { type: "duration", seconds: 61 } }, { model: "whisper-1" }))).toEqual({ audio_seconds: 61 });
    expect(metrics(await transcribe({ text: "SECRET", duration: 12.5, segments: [] }, { model: "whisper-1", response_format: "verbose_json" }))).toEqual({ audio_seconds: 12.5 });
    // Charged by tokens, so its length says nothing about the cost.
    expect(await transcribe({ text: "SECRET", duration: 12.5 }, { model: "gpt-4o-transcribe-diarize" })).toMatchObject({ usage_status: "unknown" });
    expect(await transcribe("SECRET", { model: "whisper-1", response_format: "srt" })).toMatchObject({ model_id: "whisper-1", usage_status: "unknown", usage_status_reason: "no_usage_in_response" });

    const t = setup(() => sse([{ data: { type: "transcript.text.delta", delta: "SECRET" } }, { data: { type: "transcript.text.done", text: "SECRET", usage: tokens } }]));
    for await (const _ of await t.client.audio.transcriptions.create({ file: file(), model: "gpt-4o-transcribe", stream: true })) void _;
    const l = setup(() => Response.json({ text: "SECRET", duration: 8, language: "english" }));
    await l.client.audio.translations.create({ file: file(), model: "whisper-1", response_format: "verbose_json" });
    await Promise.all([t.sdk.flush(), l.sdk.flush()]);
    expect(t.usage().map(metrics)).toEqual([{ input_uncached_tokens: 20, input_audio_tokens: 100, output_tokens: 30 }]);
    expect(l.usage()).toMatchObject([{ operation: "audio.translations.create", usage: [{ metric: "audio_seconds", quantity: 8 }] }]);
  });

  it("records speech by the character where it is charged so, and leaves the sound alone", async () => {
    const s = setup(() => new Response("SOUND"));
    expect(await (await s.client.audio.speech.create({ model: "tts-1-hd", voice: "alloy", input: "SECRET 👋" })).text()).toBe("SOUND");
    await s.client.audio.speech.create({ model: "gpt-4o-mini-tts", voice: "alloy", input: "SECRET" });
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([
      { model_id: "tts-1-hd", usage_status: "complete", usage: [{ metric: "text_characters", quantity: 8 }] },
      { model_id: "gpt-4o-mini-tts", usage_status: "unknown", usage_status_reason: "no_usage_in_response" },
    ]);
    expect(s.requests[0]!.body).not.toMatch(/SECRET/);
    const slow = harness();
    const client = slow.sdk.wrapOpenAI(new OpenAI({ apiKey: "x", maxRetries: 0, fetch: (async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); }) as typeof fetch }));
    await expect(client.audio.speech.create({ model: "tts-1", voice: "alloy", input: "hello" })).rejects.toThrow();
    await slow.sdk.flush();
    for (const e of slow.usage()) expect(e.usage_status).toBe("unknown");
  });

  const batch = (over: object = {}) => ({
    id: "batch_1", object: "batch", endpoint: "/v1/chat/completions", status: "completed", model: "gpt-6-sol", created_at: 1_766_000_000, completed_at: 1_766_003_600, request_counts: { total: 3, completed: 2, failed: 1 },
    usage: { input_tokens: 400_000, input_tokens_details: { cached_tokens: 100_000 }, output_tokens: 900, output_tokens_details: { reasoning_tokens: 100 }, total_tokens: 400_900 }, ...over,
  });

  it("records a batch once, when it has ended, for whoever started it", async () => {
    let now = batch({ status: "validating", usage: undefined, completed_at: null });
    const s = setup(() => Response.json(now));
    await s.sdk.withContext({ accountId: "firm_1" }, () => s.client.batches.create({ input_file_id: "f", endpoint: "/v1/chat/completions", completion_window: "24h" }));
    await s.client.batches.retrieve("batch_1");
    now = batch();
    // An app may make a new client for each request.
    const other = s.sdk.wrapOpenAI(new OpenAI({ apiKey: "x", fetch: (async () => Response.json(now)) as typeof fetch }));
    await Promise.all([other.batches.retrieve("batch_1"), s.client.batches.retrieve("batch_1")]);
    await s.sdk.flush();
    expect(s.usage()).toMatchObject([{
      event_id: "batch.openai.batch_1", occurred_at: "2025-12-17T20:33:20.000Z", account_id: "firm_1", model_id: "gpt-6-sol", operation: "batches", usage_status: "complete",
      conditions: { service_tier: "batch", platform: "first_party", requests: 2 },
    }]);
    expect(metrics(s.usage()[0])).toEqual({ input_uncached_tokens: 300_000, input_cache_read_tokens: 100_000, output_tokens: 900 });
  });

  it("records what is charged of batches that end otherwise, and no guess", async () => {
    const zero = { total: 3, completed: 0, failed: 3 };
    const see = async (over: object) => {
      const s = setup(() => Response.json(batch(over)));
      await s.client.batches.retrieve("batch_1");
      await s.sdk.flush();
      return s.usage();
    };
    expect(await see({ status: "cancelled", cancelled_at: 1_766_003_600 })).toMatchObject([{ usage_status: "complete", occurred_at: "2025-12-17T20:33:20.000Z" }]);
    expect(await see({ status: "failed", usage: undefined, request_counts: zero })).toEqual([]);
    expect(await see({ endpoint: "/v1/moderations" })).toEqual([]);
    expect(await see({ usage: undefined })).toMatchObject([{ usage_status: "unknown", usage_status_reason: "no_usage_in_response" }]);
    expect(await see({ endpoint: "/v1/images/generations" })).toMatchObject([{ usage_status: "unknown", usage_status_reason: "unsupported_endpoint" }]);
    const [embeddings] = await see({ endpoint: "/v1/embeddings", usage: { input_tokens: 50, output_tokens: 0, total_tokens: 50 } });
    expect(metrics(embeddings)).toEqual({ input_uncached_tokens: 50 });
  });
});
