import Latest from "@anthropic-ai/sdk";
import V0 from "anthropic-sdk-0-100";
import V1 from "anthropic-sdk-1-16";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { harness, metrics, sse } from "./support.js";

// Loaded untyped: type-checking these helpers exhausts TypeScript 6's memory.
const load = (path: string): Promise<any> => import(path);

const MODEL = "claude-opus-5-5";
const ask = { model: MODEL, max_tokens: 100, messages: [{ role: "user" as const, content: "SECRET PROMPT" }] };
const usage = (over: object = {}) => ({
  input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 3000, cache_creation_input_tokens: 700,
  cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 200 }, service_tier: "standard", speed: "standard", inference_geo: "global", ...over,
});
const message = (over: object = {}) => ({
  id: "msg_1", type: "message", role: "assistant", model: MODEL, content: [{ type: "text", text: "SECRET ANSWER" }],
  stop_reason: "end_turn", stop_sequence: null, usage: usage(), ...over,
});
const streamed = (delta: object = {}) => [
  { event: "message_start", data: { type: "message_start", message: message({ content: [], stop_reason: null, usage: usage({ output_tokens: 1 }) }) } },
  { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
  { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } } },
  { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
  { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 55, ...delta } } },
  { event: "message_stop", data: { type: "message_stop" } },
];

const versions = { "0.100": V0, "1.16": V1, latest: Latest } as unknown as Record<string, typeof Latest>;

describe.each(Object.entries(versions))("@anthropic-ai/sdk %s", (_name, Anthropic) => {
  const setup = (respond: (n: number) => Response, over: object = {}) => {
    const h = harness();
    let calls = 0;
    const client = h.sdk.wrapAnthropic(new Anthropic({ apiKey: "sk-ant-test", maxRetries: 1, fetch: (async () => respond(++calls)) as typeof fetch, ...over }));
    return { ...h, client, calls: () => calls };
  };

  it("records create() once, with non-overlapping token counts, and returns the result untouched", async () => {
    const s = setup(() => Response.json(message(), { headers: { "request-id": "req_9" } }));
    const res = await s.sdk.withContext({ accountId: "firm_1", userId: 7, featureId: "brief" }, () => s.client.messages.create(ask));
    expect(res.content[0]).toMatchObject({ text: "SECRET ANSWER" });
    expect(res._request_id).toBe("req_9");
    await s.sdk.flush();
    expect(s.events).toHaveLength(1);
    expect(s.usage()[0]).toMatchObject({
      provider: "anthropic", model_id: MODEL, operation: "messages.create", usage_status: "complete", account_id: "firm_1", user_id: "7", feature_id: "brief",
      conditions: { service_tier: "standard", speed: "standard", inference_geo: "global", platform: "first_party" },
    });
    expect(metrics(s.usage()[0])).toEqual({
      input_uncached_tokens: 100, input_cache_read_tokens: 3000, input_cache_write_5m_tokens: 500, input_cache_write_1h_tokens: 200, output_tokens: 20,
    });
    expect(s.requests[0]!.body).not.toMatch(/SECRET/);
  });

  it("records the calls of copies made with withOptions(), and of their copies, once", async () => {
    const s = setup(() => Response.json(message()));
    const copy = s.client.withOptions({ timeout: 5_000 });
    expect(copy).not.toBe(s.client);
    expect(copy.timeout).toBe(5_000);
    // An app that already wraps its copies counts nothing twice.
    s.sdk.wrapAnthropic(copy);
    for (const c of [s.client, copy, copy.withOptions({ maxRetries: 0 })]) await c.messages.create(ask);
    await s.sdk.flush();
    expect(s.usage().map((e) => [e.usage_status, e.conditions?.platform])).toEqual(Array(3).fill(["complete", "first_party"]));
    expect(s.problems).toEqual([]);
  });

  it("doesn't take a copy for another address to be at the first one's prices", async () => {
    const h = harness();
    const client = h.sdk.wrapAnthropic(new Anthropic({ apiKey: "sk-ant-test", baseURL: "https://pass.test", fetch: (async () => Response.json(message())) as typeof fetch }), { platform: "first_party" });
    await client.withOptions({ timeout: 5_000 }).messages.create(ask);
    await client.withOptions({ baseURL: "https://other.test" }).messages.create(ask);
    await h.sdk.flush();
    expect(h.usage().map((e) => e.conditions?.platform)).toEqual(["first_party", "other"]);
  });

  it("keeps withResponse() and asResponse() working", async () => {
    const s = setup(() => Response.json(message(), { headers: { "request-id": "req_9" } }));
    const { data, response, request_id } = await s.client.messages.create(ask).withResponse();
    expect([data.id, response.status, request_id]).toEqual(["msg_1", 200, "req_9"]);
    const raw = await s.client.messages.create(ask).asResponse();
    expect(await raw.json()).toMatchObject({ id: "msg_1" });
    await s.sdk.flush();
    expect(s.usage().map((e) => [e.usage_status, e.usage_status_reason])).toEqual([["complete", undefined], ["unknown", "raw_response"]]);
  });

  it("records a create({stream: true}) once, using the final totals", async () => {
    const s = setup(() => sse(streamed()));
    const types: string[] = [];
    for await (const e of await s.client.messages.create({ ...ask, stream: true })) types.push(e.type);
    expect(types).toHaveLength(6);
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
    expect(metrics(s.usage()[0])).toMatchObject({ input_uncached_tokens: 100, output_tokens: 55, input_cache_write_1h_tokens: 200 });
    expect(s.usage()[0]!.usage_status).toBe("complete");
  });

  it("records the stream() helper once", async () => {
    const s = setup(() => sse(streamed()));
    const final = await s.client.messages.stream(ask).finalMessage();
    expect(final.usage.output_tokens).toBe(55);
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
    expect(metrics(s.usage()[0]).output_tokens).toBe(55);
  });

  it("marks a stream the app stops reading as partial, without an output count", async () => {
    const s = setup(() => sse(streamed()));
    for await (const e of await s.client.messages.create({ ...ask, stream: true })) if (e.type === "content_block_delta") break;
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
    expect(s.usage()[0]).toMatchObject({ usage_status: "partial", usage_status_reason: "stream_interrupted" });
    expect(metrics(s.usage()[0])).not.toHaveProperty("output_tokens");
  });

  it("marks a stream whose connection drops as partial and still raises the error", async () => {
    const s = setup(() => sse(streamed(), { cutAfter: 3 }));
    await expect((async () => {
      for await (const _ of await s.client.messages.create({ ...ask, stream: true })) void _;
    })()).rejects.toThrow();
    await s.sdk.flush();
    expect(s.usage().map((u) => u.usage_status)).toEqual(["partial"]);
  });

  it("doesn't record requests the provider refused, and records a retried call once", async () => {
    const s = setup((n) => (n === 1 ? Response.json({ type: "error", error: { type: "overloaded_error", message: "x" } }, { status: 529, headers: { "retry-after-ms": "1" } }) : Response.json(message())));
    await s.client.messages.create(ask);
    expect(s.calls()).toBe(2);
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);

    const bad = setup(() => Response.json({ type: "error", error: { type: "invalid_request_error", message: "x" } }, { status: 400 }));
    await expect(bad.client.messages.create(ask)).rejects.toMatchObject({ status: 400 });
    await bad.sdk.flush();
    expect(bad.events).toHaveLength(0);
  });

  it("records a cancelled call as unknown, not free", async () => {
    const h = harness();
    const client = h.sdk.wrapAnthropic(new Anthropic({
      apiKey: "x", maxRetries: 0,
      fetch: ((_u: unknown, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch,
    }));
    const abort = new AbortController();
    const call = client.messages.create(ask, { signal: abort.signal });
    setTimeout(() => abort.abort(), 5);
    await expect(call).rejects.toThrow();
    await h.sdk.flush();
    expect(h.usage()).toMatchObject([{ usage_status: "unknown", usage_status_reason: "cancelled_or_timed_out", model_id: MODEL, usage: [] }]);
  });

  it("wraps once however often it is asked to", async () => {
    const s = setup(() => Response.json(message()));
    s.sdk.wrapAnthropic(s.sdk.wrapAnthropic(s.client));
    await s.client.messages.create(ask);
    await s.sdk.flush();
    expect(s.usage()).toHaveLength(1);
  });

  describe.each(["messages", "beta"] as const)("%s batches", (kind) => {
    const line = (id: string, over: object = {}) => ({ custom_id: `SECRET ${id}`, result: { type: "succeeded", message: message({ usage: usage({ service_tier: "batch" }), ...over }) } });
    const lines = [
      line("1"), line("2"), line("long", { usage: usage({ input_tokens: 150_000 }) }), line("other", { model: "claude-haiku-5-5" }),
      { custom_id: "SECRET 5", result: { type: "errored", error: { type: "error" } } }, { custom_id: "SECRET 6", result: { type: "expired" } },
    ];
    const batch = { id: "msgbatch_1", type: "message_batch", processing_status: "ended", ended_at: "2026-12-20T10:00:00Z", results_url: "https://api.anthropic.com/v1/messages/batches/msgbatch_1/results", request_counts: { succeeded: 4 } };
    const serve = (order = lines) => {
      const h = harness();
      const client = h.sdk.wrapAnthropic(new Anthropic({ apiKey: "x", fetch: (async (url: string) => (/results/.test(String(url)) ? new Response(order.map((l) => JSON.stringify(l)).join("\n")) : Response.json(batch))) as typeof fetch }));
      const batches = (kind === "beta" ? client.beta.messages.batches : client.messages.batches) as typeof client.messages.batches;
      return { ...h, batches };
    };
    const readAll = async (s: ReturnType<typeof serve>) => { let n = 0; for await (const _ of await s.batches.results("msgbatch_1")) n++; return n; };

    it("adds up what succeeded, once, for whoever started it", async () => {
      const s = serve();
      await s.sdk.withContext({ accountId: "firm_1" }, () => s.batches.create({ requests: [] }));
      expect(await readAll(s)).toBe(6);
      expect(await readAll(s)).toBe(6);
      await s.sdk.flush();
      expect(s.usage()).toHaveLength(3);
      for (const e of s.usage()) expect(e).toMatchObject({ account_id: "firm_1", occurred_at: "2026-12-20T10:00:00.000Z", usage_status: "complete", conditions: { service_tier: "batch", platform: "first_party" } });
      const two = s.usage().find((e) => e.conditions?.requests === 2)!;
      expect(two.model_id).toBe(MODEL);
      expect(metrics(two)).toEqual({ input_uncached_tokens: 200, input_cache_read_tokens: 6_000, input_cache_write_5m_tokens: 1_000, input_cache_write_1h_tokens: 400, output_tokens: 40 });
      expect(s.requests[0]!.body).not.toMatch(/SECRET/);
    });

    it("gives the same ids in another process, whatever the order", async () => {
      const [a, b] = [serve(), serve([...lines].reverse())];
      await Promise.all([readAll(a), readAll(b)]);
      await Promise.all([a.sdk.flush(), b.sdk.flush()]);
      const seen = (s: typeof a) => Object.fromEntries(s.usage().map((e) => [e.event_id, [e.model_id, e.conditions, metrics(e)]]));
      expect(Object.keys(seen(a))).toHaveLength(3);
      expect(seen(b)).toEqual(seen(a));
    });

    it("shows a gap when the app stops reading, and the whole once it reads on", async () => {
      const s = serve();
      for await (const _ of await s.batches.results("msgbatch_1")) break;
      await s.sdk.flush();
      expect(s.usage()).toMatchObject([{ usage_status: "unknown", usage_status_reason: "stream_interrupted", usage: [] }]);
      await readAll(s);
      await s.sdk.flush();
      expect(s.usage().filter((e) => e.usage_status === "complete")).toHaveLength(3);
    });
  });
});

describe("Anthropic billing rules", () => {
  const run = async (body: object, over: object = {}) => {
    const h = harness();
    const client = h.sdk.wrapAnthropic(new Latest({ apiKey: "x", fetch: (async () => Response.json(body)) as typeof fetch, ...over }));
    await client.beta.messages.create(ask);
    await h.sdk.flush();
    return h.usage();
  };

  it("prices advisor, compaction and fallback steps separately instead of using the top-level totals", async () => {
    const step = (type: string, model: string | null, i: number, o: number) => ({ type, ...(model ? { model } : {}), input_tokens: i, output_tokens: o, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null });
    const events = await run(message({
      usage: usage({
        input_tokens: 30, output_tokens: 9, server_tool_use: { web_search_requests: 2, web_fetch_requests: 0 },
        iterations: [step("compaction", null, 5000, 400), step("message", MODEL, 10, 4), step("advisor_message", "claude-fable-5-2", 900, 300), step("message", MODEL, 20, 5)],
      }),
    }));
    expect(events.map((e) => [e.operation, e.model_id, metrics(e)])).toEqual([
      ["beta.messages.create:compaction", MODEL, { input_uncached_tokens: 5000, output_tokens: 400 }],
      ["beta.messages.create", MODEL, { input_uncached_tokens: 10, output_tokens: 4 }],
      ["beta.messages.create:advisor_message", "claude-fable-5-2", { input_uncached_tokens: 900, output_tokens: 300 }],
      ["beta.messages.create", MODEL, { input_uncached_tokens: 20, output_tokens: 5 }],
      ["beta.messages.create:server_tools", MODEL, { web_search_requests: 2 }],
    ]);
  });

  it("flags a declined first attempt before a fallback as uncertain", async () => {
    const step = (type: string, model: string, o: number) => ({ type, model, input_tokens: 50, output_tokens: o, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null });
    const events = await run(message({ model: "claude-opus-4-8", usage: usage({ iterations: [step("message", MODEL, 0), step("fallback_message", "claude-opus-4-8", 40)] }) }));
    expect(events.map((e) => [e.model_id, e.conditions?.billed])).toEqual([[MODEL, "uncertain"], ["claude-opus-4-8", undefined]]);
  });

  it("uses the top-level totals when every step is an ordinary one", async () => {
    const events = await run(message({ usage: usage({ iterations: [{ type: "message", input_tokens: 60, output_tokens: 10 }, { type: "message", input_tokens: 40, output_tokens: 10 }] }) }));
    expect(events).toHaveLength(1);
    expect(metrics(events[0]).input_uncached_tokens).toBe(100);
  });

  it("knows which refusals are billed", async () => {
    const refusal = (category: string) => message({ content: [], stop_reason: "refusal", stop_details: { type: "refusal", category }, usage: usage({ output_tokens: 0 }) });
    expect((await run(refusal("cyber")))[0]!.conditions?.billed).toBe("no");
    expect((await run(refusal("bio")))[0]!.conditions?.billed).toBe("yes");
  });

  it("marks calls through another platform, where list prices don't apply", async () => {
    expect((await run(message(), { baseURL: "https://gateway.example.com" }))[0]!.conditions?.platform).toBe("other");
  });

  it("records each turn of the tool runner", async () => {
    const h = harness();
    let n = 0;
    const client = h.sdk.wrapAnthropic(new Latest({
      apiKey: "x",
      fetch: (async () => Response.json(++n === 1 ? message({ id: "msg_a", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "add", input: { a: 1 } }] }) : message())) as typeof fetch,
    }));
    const { betaZodTool } = await load("@anthropic-ai/sdk/helpers/beta/zod");
    const tool = betaZodTool({ name: "add", description: "d", inputSchema: z.object({ a: z.number() }), run: async () => "2" });
    await client.beta.messages.toolRunner({ ...ask, tools: [tool] });
    await h.sdk.flush();
    expect(h.usage()).toHaveLength(2);
  });

  it("records the parse() helper once", async () => {
    const h = harness();
    const client = h.sdk.wrapAnthropic(new Latest({ apiKey: "x", fetch: (async () => Response.json(message({ content: [{ type: "text", text: "{\"a\":1}" }] }))) as typeof fetch }));
    const { zodOutputFormat } = await load("@anthropic-ai/sdk/helpers/zod");
    const res = await client.messages.parse({ ...ask, output_config: { format: zodOutputFormat(z.object({ a: z.number() })) } });
    expect(res.parsed_output).toEqual({ a: 1 });
    await h.sdk.flush();
    expect(h.usage()).toHaveLength(1);
  });
});
