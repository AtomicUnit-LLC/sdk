import OpenAI from "openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAtomicUnit } from "../src/index.js";
import type { ActivityEvent, RecordedEvent } from "../src/schema.js";
import { harness, TEST_KEY } from "./support.js";

const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));
const searches = (h: ReturnType<typeof harness>) => h.sdk.recordUsage({ provider: "tavily", modelId: "search-basic", usage: [{ metric: "search_requests", quantity: 1 }] });

afterEach(() => vi.unstubAllEnvs());

describe("context", () => {
  it("keeps 200 concurrent users and features apart", async () => {
    const h = harness();
    await Promise.all(Array.from({ length: 200 }, (_, i) =>
      h.sdk.withContext({ accountId: `firm_${i % 10}`, userId: `user_${i}` }, () =>
        h.sdk.withActivity({ featureId: `feature_${i % 3}`, activityId: "work" }, async () => {
          await tick(Math.random() * 5);
          h.sdk.recordUsage({ provider: "p", modelId: `m_${i}`, usage: [{ metric: "calls", quantity: 1 }] });
          await tick(Math.random() * 5);
        }))));
    await h.sdk.flush();
    expect(h.usage()).toHaveLength(200);
    for (const e of h.usage()) {
      const i = Number(e.model_id.slice(2));
      expect(e).toMatchObject({ account_id: `firm_${i % 10}`, user_id: `user_${i}`, feature_id: `feature_${i % 3}` });
    }
    expect(new Set(h.usage().map((e) => e.execution_id)).size).toBe(200);
  });

  it("puts everything in one activity under one execution and records its outcome once", async () => {
    const h = harness();
    const out = await h.sdk.withActivity({ accountId: "a", featureId: "f", activityId: "x" }, async () => {
      searches(h);
      await tick();
      h.sdk.recordCost({ provider: "mail", amount: "0.04", currency: "USD", sourceId: "s1" });
      return 42;
    });
    expect(out).toBe(42);
    await h.sdk.flush();
    expect(h.events.map((e) => e.event_type)).toEqual(["usage", "cost", "activity"]);
    expect(new Set(h.events.map((e) => e.execution_id)).size).toBe(1);
    expect(h.events[2]).toMatchObject({ outcome: "completed", activity_id: "x" });
  });

  it("records failures and rethrows the same error, sync or async", async () => {
    const h = harness();
    const err = new Error("boom");
    expect(() => h.sdk.withActivity({ activityId: "s" }, () => { throw err; })).toThrow(err);
    await expect(h.sdk.withActivity({ activityId: "a" }, async () => { throw err; })).rejects.toBe(err);
    await h.sdk.flush();
    expect(h.events.map((e) => (e as ActivityEvent).outcome)).toEqual(["failed", "failed"]);
  });

  it("waits for a stream before recording the outcome, without losing the activity", async () => {
    const h = harness();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    let finish!: () => void;
    const good = new Promise<void>((r) => (finish = r));
    h.sdk.withActivity({ activityId: "ask" }, (run) => run.until(good));
    h.sdk.withActivity({ activityId: "ask_failed" }, (run) => run.until(tick().then(() => { throw new Error("cut off"); })));
    expect(() => h.sdk.withActivity({ activityId: "ask_threw" }, (run) => {
      run.until(Promise.reject(new Error("stream")));
      throw new Error("mine");
    })).toThrow("mine");
    await tick(5);
    await h.sdk.flush();
    const outcomes = () => h.events.filter((e): e is ActivityEvent => e.event_type === "activity").map((e) => [e.activity_id, e.outcome]).sort();
    expect(outcomes()).toEqual([["ask_failed", "failed"], ["ask_threw", "failed"]]);
    finish();
    await tick();
    await h.sdk.flush();
    expect(outcomes()).toContainEqual(["ask", "completed"]);
    expect(outcomes()).toHaveLength(3);
    expect(unhandled).not.toHaveBeenCalled();
    process.off("unhandledRejection", unhandled);
  });

  it("links a nested activity to the outer execution", async () => {
    const h = harness();
    await h.sdk.withActivity({ accountId: "a", activityId: "outer" }, () => h.sdk.withActivity({ activityId: "inner" }, async () => {}));
    await h.sdk.flush();
    const [inner, outer] = h.events as [RecordedEvent, RecordedEvent];
    expect(inner).toMatchObject({ activity_id: "inner", account_id: "a", parent_execution_id: outer.execution_id });
    expect(outer.parent_execution_id).toBeUndefined();
  });

  it("drops the inherited user when the account changes, and clears values set to null", async () => {
    const h = harness();
    h.sdk.withContext({ accountId: "a", userId: "u" }, () => {
      h.sdk.withContext({ accountId: "b" }, () => searches(h));
      h.sdk.withContext({ accountId: null, userId: null, featureId: "nightly" }, () => searches(h));
      h.sdk.withContext({ featureId: "same" }, () => searches(h));
    });
    await h.sdk.flush();
    expect(h.events.map((e) => [e.account_id, e.user_id])).toEqual([["b", undefined], [undefined, undefined], ["a", "u"]]);
  });

  it("crosses a queue without inventing anything, and ignores tampered payloads", async () => {
    const h = harness();
    const queued = h.sdk.withActivity({ accountId: "a", activityId: "enqueue" }, () => JSON.stringify(h.sdk.serializeContext()));
    h.sdk.runWithContext(queued, () => searches(h));
    h.sdk.runWithContext({ v: 1, account_id: "x y@z", evil: "1" } as never, () => searches(h));
    h.sdk.runWithContext("not json", () => searches(h));
    await h.sdk.flush();
    const [done, joined, tampered, junk] = h.events;
    expect(joined).toMatchObject({ account_id: "a", execution_id: done!.execution_id });
    expect(joined!.user_id).toBeUndefined();
    expect(tampered!.account_id).toBeUndefined();
    expect(tampered).not.toHaveProperty("evil");
    expect(junk!.execution_id).toBeUndefined();
  });

  it("never sends an email address as an identifier, but keeps the cost", async () => {
    const h = harness();
    h.sdk.withContext({ accountId: "a", userId: "jane@example.com" }, () => searches(h));
    await h.sdk.flush();
    expect(h.requests[0]!.body).not.toContain("jane");
    expect(h.usage()).toHaveLength(1);
    expect(h.problems[0]).toMatchObject({ code: "invalid_identifier" });
    expect(JSON.stringify(h.problems)).not.toContain("jane");
  });
});

describe("names", () => {
  const named = (h: ReturnType<typeof harness>) => h.names.map((e) => `${e.kind} ${e.subject_id}=${e.name}`);

  it("sends each name once, next to the costs and never inside them", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.sdk.withContext({ accountId: "f1", accountName: " Acme  Advocacy ", userId: "u1", userName: "Zoë O\u2019Neil" }, () => searches(h));
    h.sdk.withContext({ accountId: "f1", userId: "u1" }, () => searches(h));
    await h.sdk.flush();
    expect(named(h)).toEqual(["account f1=Acme Advocacy", "user u1=Zoë O\u2019Neil"]);
    expect(JSON.stringify(h.usage())).not.toContain("Acme");
    h.sdk.withContext({ accountId: "f1", accountName: "Acme Group" }, () => searches(h));
    await h.sdk.flush();
    expect(named(h).at(-1)).toBe("account f1=Acme Group");
  });

  it("doesn't name someone who caused nothing", async () => {
    const h = harness();
    h.sdk.withContext({ accountId: "f1", accountName: "Acme", userId: "u1", userName: "Jane" }, () => {});
    await h.sdk.flush();
    expect([h.events, h.names]).toEqual([[], []]);
  });

  it("refuses an email address and still records the cost", async () => {
    const h = harness();
    h.sdk.withContext({ accountId: "f1", userId: "u1", userName: "jane@example.com" }, () => searches(h));
    await h.sdk.flush();
    expect(named(h)).toEqual([]);
    expect(h.usage()).toHaveLength(1);
    expect(h.problems).toMatchObject([{ code: "invalid_name" }]);
    expect(JSON.stringify(h.problems)).not.toContain("jane");
  });

  it("keeps concurrent names with their own ids, and never carries a user's name to another account", async () => {
    const h = harness();
    await Promise.all(Array.from({ length: 50 }, (_, i) => h.sdk.withContext({ accountId: `f${i}`, accountName: `Firm ${i}`, userId: `u${i}`, userName: `User ${i}` }, async () => {
      await tick(Math.random() * 5);
      h.sdk.withContext({ accountId: `other${i}`, userName: "Nobody" }, () => searches(h));
      searches(h);
    })));
    await h.sdk.flush();
    expect(named(h).sort()).toEqual(Array.from({ length: 50 }, (_, i) => [`account f${i}=Firm ${i}`, `user u${i}=User ${i}`]).flat().sort());
  });

  it("names the features and agents that were used, from one list", async () => {
    const h = harness({ featureNames: { ask: "Ask a question", unused: "Unused" }, agentNames: { research: "Research agent" } });
    for (let i = 0; i < 2; i++) h.sdk.withActivity({ featureId: "ask", activityId: "answer", agentId: "research" }, () => searches(h));
    await h.sdk.flush();
    expect(named(h)).toEqual(["feature ask=Ask a question", "agent research=Research agent"]);
    expect(h.usage()[0]).toMatchObject({ feature_id: "ask", agent_id: "research" });
    expect(JSON.stringify(h.events)).not.toContain("Research agent");
  });

  it("names an agent a customer created, over the fixed list", async () => {
    const h = harness({ agentNames: { a1: "Fixed" } });
    h.sdk.withContext({ agentId: "a1", agentName: "Their own agent" }, () => searches(h));
    h.sdk.withContext({ agentId: "a2", agentName: "Another" }, () => h.sdk.withContext({ agentId: null }, () => searches(h)));
    await h.sdk.flush();
    expect(named(h)).toEqual(["agent a1=Their own agent"]);
    expect(h.usage()[1]).not.toHaveProperty("agent_id");
  });

  it("keeps the fixed names however many customers there are", async () => {
    const h = harness({ featureNames: { ask: "Ask" }, maxQueueSize: 20_000 });
    for (let i = 0; i < 6_000; i++) h.sdk.withContext({ accountId: `f${i}`, accountName: `Firm ${i}` }, () => {});
    h.sdk.withContext({ featureId: "ask" }, () => searches(h));
    await h.sdk.flush();
    expect(named(h)).toEqual(["feature ask=Ask"]);
  });

  it("reports unusable lists of names and carries on", async () => {
    for (const bad of [null, "text", { ask: "a@b.c" }, { "not an id": "X" }, { ask: 5 }]) {
      const h = harness({ featureNames: bad as never });
      h.sdk.withContext({ featureId: "ask" }, () => searches(h));
      await h.sdk.flush();
      expect(named(h)).toEqual([]);
      expect(h.usage()).toHaveLength(1);
    }
  });

  it("names the customer when work is handed to a queue, without putting the name in the job", async () => {
    const h = harness();
    const job = h.sdk.withContext({ accountId: "f1", accountName: "Acme" }, () => h.sdk.serializeContext());
    await h.sdk.flush();
    expect(named(h)).toEqual(["account f1=Acme"]);
    expect(job).toEqual({ v: 2, account_id: "f1" });
  });
});

describe("records", () => {
  it("reports bad input instead of throwing", async () => {
    const h = harness();
    h.sdk.recordCost({ provider: "p", amount: -1, currency: "USD", sourceId: "s" });
    h.sdk.recordCost({ provider: "p", amount: "1", currency: "dollars", sourceId: "s" });
    h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: Number.NaN }] });
    h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [] });
    h.sdk.recordRevenue(undefined as never);
    await h.sdk.flush();
    expect(h.events).toHaveLength(0);
    expect(h.problems.map((p) => p.code)).toEqual(Array(5).fill("invalid_event"));
  });

  it("writes small numbers as plain decimals", async () => {
    const h = harness();
    h.sdk.recordCost({ provider: "p", amount: 0.0000001, currency: "USD", sourceId: "s" });
    h.sdk.recordCost({ provider: "p", amount: 100, currency: "USD", sourceId: "s2" });
    await h.sdk.flush();
    expect(h.events.map((e) => (e as { amount: string }).amount)).toEqual(["0.0000001", "100"]);
  });
});

describe("failing open", () => {
  it.each([
    ["the service is down", () => { throw new TypeError("fetch failed"); }, "delivery_failed"],
    ["the service errors", () => new Response("", { status: 500 }), "delivery_failed"],
    ["the quota is used up", () => new Response("", { status: 429 }), "rate_limited"],
    ["the key is revoked", () => new Response("", { status: 401 }), "key_rejected"],
  ] as const)("the app carries on when %s", async (_n, respond, code) => {
    const h = harness({}, respond as () => Response);
    const out = await h.sdk.withActivity({ activityId: "x" }, async () => "result");
    expect(out).toBe("result");
    await expect(h.sdk.flush()).resolves.toBeUndefined();
    expect(h.problems.at(-1)!.code).toBe(code);
    expect(h.sdk.diagnostics().dropped).toBe(1);
    expect(JSON.stringify(h.problems)).not.toContain(TEST_KEY);
  });

  it("resends with the same event ids", async () => {
    const h = harness({}, (n) => (n < 3 ? new Response("", { status: 503 }) : Response.json({ results: [] })));
    searches(h);
    await h.sdk.flush();
    expect(h.requests).toHaveLength(3);
    expect(new Set(h.requests.map((r) => r.body)).size).toBe(1);
    expect(h.events).toHaveLength(1);
  });

  it("gives up on a service that never answers", async () => {
    const h = harness({
      timeoutMs: 20,
      fetch: ((_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch,
    });
    searches(h);
    await h.sdk.flush();
    expect(h.problems.at(-1)!.message).toContain("timed out");
  });

  it("bounds memory", async () => {
    const h = harness({ maxQueueSize: 5 });
    for (let i = 0; i < 20; i++) searches(h);
    expect(h.sdk.diagnostics()).toMatchObject({ queued: 5, dropped: 15 });
  });

  it("does nothing without a key, when switched off, or with an unsafe endpoint", async () => {
    vi.stubEnv("ATOMICUNIT_INGESTION_KEY", "");
    const fetchSpy = vi.fn();
    for (const o of [{}, { ingestionKey: TEST_KEY, enabled: false }, { ingestionKey: TEST_KEY, endpoint: "http://evil.test" }, { ingestionKey: "sk-ant-oops" }]) {
      const sdk = createAtomicUnit({ endpoint: "https://ingest.test", silent: true, fetch: fetchSpy as never, ...o });
      const client = { messages: { create: () => "same" } };
      const before = client.messages.create;
      expect(sdk.wrapAnthropic(client).messages.create).toBe(before);
      expect(sdk.withActivity({ activityId: "x" }, () => 1)).toBe(1);
      sdk.recordCost({ provider: "p", amount: "1", currency: "USD", sourceId: "s" });
      await sdk.flush();
      expect(sdk.diagnostics().enabled).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("survives an unrecognised client", () => {
    const h = harness();
    const odd = { hello: 1 };
    expect(h.sdk.wrapAnthropic(odd)).toBe(odd);
    expect(h.problems[0]!.code).toBe("adapter_unsupported");
  });
});

describe("delivery", () => {
  it("hands delivery to the host's background hook once per burst, and waits for deliveries under way", async () => {
    const tasks: (() => Promise<void>)[] = [];
    const h = harness({ background: (t) => void tasks.push(t) });
    searches(h);
    searches(h);
    expect(tasks).toHaveLength(1);
    await tasks[0]!();
    expect(h.events).toHaveLength(2);
    searches(h);
    expect(tasks).toHaveLength(2);
  });

  it("still delivers when the background hook isn't available", async () => {
    const h = harness({ flushIntervalMs: 5, background: () => { throw new Error("called outside a request scope"); } });
    searches(h);
    await tick(40);
    expect(h.events).toHaveLength(1);
  });

  it("warns on a serverless host without a background hook", () => {
    vi.stubEnv("VERCEL", "1");
    expect(harness().problems.map((p) => p.code)).toEqual(["no_background_delivery"]);
  });

  it("takes the environment from the key and warns about a mismatch", async () => {
    const h = harness({ environment: "production" });
    expect(h.problems[0]!.code).toBe("environment_mismatch");
    const t = harness();
    searches(t);
    await t.sdk.flush();
    expect(t.events[0]!.environment).toBe("test");
    expect(t.requests[0]!.headers.get("authorization")).toBe(`Bearer ${TEST_KEY}`);
  });

  it("takes a batch another process recorded first as a repeat, and any other conflict as a problem", async () => {
    const conflicts = (id: string) => () => Response.json({ results: [{ index: 0, event_id: id, status: "conflict", code: "event_conflict" }] });
    const batch = harness({}, conflicts("batch.openai.batch_1"));
    const client = batch.sdk.wrapOpenAI(new OpenAI({ apiKey: "x", fetch: (async () => Response.json({ id: "batch_1", status: "completed", model: "m", usage: { input_tokens: 1, output_tokens: 1 } })) as typeof fetch }));
    await client.batches.retrieve("batch_1");
    const own = harness({}, conflicts("mine"));
    own.sdk.recordUsage({ provider: "acme", modelId: "x", usage: [{ metric: "calls", quantity: 1 }], eventId: "mine" });
    await Promise.all([batch.sdk.flush(), own.sdk.flush()]);
    expect(batch.problems).toEqual([]);
    expect(own.problems).toMatchObject([{ code: "event_rejected" }]);
  });

  it("splits large bursts into batches", async () => {
    const h = harness();
    for (let i = 0; i < 450; i++) searches(h);
    await h.sdk.flush();
    expect(h.requests.length).toBe(3);
    expect(h.events).toHaveLength(450);
  });
});
