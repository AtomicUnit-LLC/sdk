// What a second outside review, of 0.6.0, found. Eleven of these fail on 0.6.0; the others guard the fixes on every provider version.
import Anthropic from "@anthropic-ai/sdk";
import AnthropicOld from "anthropic-sdk-0-100";
import Anthropic116 from "anthropic-sdk-1-16";
import OpenAI from "openai";
import OpenAI5 from "openai-5";
import OpenAI6 from "openai-6";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAtomicUnit } from "../src/index.js";
import { ALL_NAMED, harness } from "./support.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SECRET = "s".repeat(40);

/** How many unhandled failures Node reports while `fn` runs. */
async function unhandled(fn: () => unknown): Promise<number> {
  const before = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  const seen = vi.fn();
  process.on("unhandledRejection", seen);
  try {
    await fn();
    await wait(50);
  } finally {
    process.off("unhandledRejection", seen);
    for (const l of before) process.on("unhandledRejection", l);
  }
  return seen.mock.calls.length;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a failed provider call the application handles", () => {
  const busy = (async () => Response.json({ error: { type: "rate_limit_error", message: "slow down" } }, { status: 429 })) as typeof fetch;
  const ask = { model: "m", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
  const openai = { "openai 5": OpenAI5, "openai 6": OpenAI6, "openai latest": OpenAI } as unknown as Record<string, typeof OpenAI>;
  const anthropic = { "anthropic 0.100": AnthropicOld, "anthropic 1.16": Anthropic116, "anthropic latest": Anthropic } as unknown as Record<string, typeof Anthropic>;

  it.each(Object.keys(openai))("doesn't end the process, with %s", async (name) => {
    for (const off of [false, true]) {
      const h = harness(off ? { enabled: false } : {});
      const client = h.sdk.wrapOpenAI(new openai[name]!({ apiKey: "fake", maxRetries: 0, fetch: busy }));
      const call = () => client.chat.completions.create(ask);
      expect(await unhandled(async () => {
        await call().catch(() => {});
        await call().withResponse().catch(() => {});
        await call().asResponse().catch(() => {});
        await client.chat.completions.parse(ask).catch(() => {});
        await h.sdk.withActivity({ activityId: "a" }, () => call()).catch(() => {});
        try {
          await call();
        } catch {
          // handled
        }
      }), `${name}, ${off ? "switched off" : "on"}`).toBe(0);
    }
  });

  it.each(Object.keys(anthropic))("doesn't end the process, with %s", async (name) => {
    const h = harness();
    const client = h.sdk.wrapAnthropic(new anthropic[name]!({ apiKey: "fake", maxRetries: 0, fetch: busy }));
    expect(await unhandled(async () => {
      await client.messages.create(ask).catch(() => {});
      await client.messages.create(ask).withResponse().catch(() => {});
      await h.sdk.withActivity({ activityId: "a" }, () => client.messages.create(ask)).catch(() => {});
    })).toBe(0);
  });

  it("is still reported by Node when nobody handles it, as without the SDK", async () => {
    const plain = new OpenAI({ apiKey: "fake", maxRetries: 0, fetch: busy });
    const h = harness();
    const wrapped = h.sdk.wrapOpenAI(new OpenAI({ apiKey: "fake", maxRetries: 0, fetch: busy }));
    const forgotten = async (c: OpenAI) => {
      void c.chat.completions.create(ask);
      void c.chat.completions.create(ask).then(() => {});
    };
    expect(await unhandled(() => forgotten(wrapped))).toBe(await unhandled(() => forgotten(plain)));
  });

  it("is still measured when it succeeds, once per call, on every version", async () => {
    const answer = (async () => Response.json({ id: "c", object: "chat.completion", created: 1, model: "m", choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })) as typeof fetch;
    for (const OpenAIVersion of Object.values(openai)) {
      const h = harness();
      const client = h.sdk.wrapOpenAI(new OpenAIVersion({ apiKey: "fake", fetch: answer }));
      const p = client.chat.completions.create(ask);
      await p;
      await p;
      await client.chat.completions.create(ask).withResponse();
      await h.sdk.flush();
      expect(h.usage()).toHaveLength(2);
    }
  });
});

describe("work that only looks like a promise", () => {
  /** Like a Drizzle, Knex or Supabase query: it runs each time it is awaited. */
  const query = () => {
    const q = { runs: 0, then(ok: (v: string) => unknown, bad?: (e: unknown) => unknown) {
      q.runs++;
      return Promise.resolve("row").then(ok, bad);
    } };
    return q;
  };

  it.each([["on", {}], ["switched off", { enabled: false }], ["without a key", { ingestionKey: "" }]] as const)("runs once in an activity, %s", async (_name, options) => {
    const h = harness(options);
    const q = query();
    expect(await h.sdk.withActivity({ activityId: "import" }, () => q)).toBe("row");
    expect(q.runs).toBe(1);
    const later = query();
    await h.sdk.withActivity({ activityId: "import" }, (run) => {
      run.until(later as unknown as PromiseLike<unknown>);
      return "done";
    });
    expect(later.runs).toBe(0);
  });

  it("isn't given an outcome, because it isn't known", async () => {
    const h = harness();
    await h.sdk.withActivity({ activityId: "import" }, () => query());
    await h.sdk.withActivity({ activityId: "import" }, async () => "row");
    await h.sdk.flush();
    expect(h.events.filter((e) => e.event_type === "activity")).toHaveLength(1);
  });

  it("keeps a Promise subclass's failure visible to Node", async () => {
    class Mine<T> extends Promise<T> {}
    const h = harness();
    expect(await unhandled(() => {
      void h.sdk.withActivity({ activityId: "a" }, () => Mine.reject(new Error("lost")));
    })).toBe(1);
  });
});

describe("flush()", () => {
  it("waits only for what was queued when it was called", async () => {
    const h = harness({}, async () => {
      await wait(100);
      return Response.json({ results: [] });
    });
    // Other requests, each recording a cost and waiting for it, as the guide suggests on serverless hosts.
    const busy = setInterval(() => {
      h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
      void h.sdk.flush();
    }, 20);
    try {
      await wait(150);
      h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
      const from = Date.now();
      await h.sdk.flush();
      expect(Date.now() - from).toBeLessThan(450);
    } finally {
      clearInterval(busy);
    }
  });
});

describe("two AtomicUnit clients in one process", () => {
  it("each apply their own policy to context the other one set", async () => {
    const named = harness({ policy: ALL_NAMED });
    const anonymous = harness({ policy: { ...ALL_NAMED, customer: "anonymous", user: "anonymous" }, idSecret: SECRET });
    const off = harness({ policy: { ...ALL_NAMED, customer: "disabled", user: "disabled" } });
    const cost = (h: ReturnType<typeof harness>) => h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
    named.sdk.withContext({ accountId: "4915112345678900", userId: "jane.roe" }, () => {
      cost(named);
      cost(anonymous);
      cost(off);
      anonymous.sdk.withContext({ featureId: "f" }, () => cost(off));
    });
    for (const h of [named, anonymous, off]) await h.sdk.flush();
    expect(named.events[0]).toMatchObject({ account_id: "4915112345678900", user_id: "jane.roe" });
    expect(anonymous.events[0]!.account_id).toMatch(/^p_/);
    expect(anonymous.events[0]!.user_id).toMatch(/^p_/);
    for (const e of off.events) expect([e.account_id, e.user_id]).toEqual([undefined, undefined]);
    expect(JSON.stringify([...anonymous.requests, ...off.requests])).not.toMatch(/4915112345678900|jane\.roe/);
  });
});

describe("callbacks given by the application", () => {
  it("can fail without ending the process", async () => {
    expect(await unhandled(async () => {
      const a = createAtomicUnit({
        ingestionKey: "", silent: true, policy: { revision: 1 } as never,
        onDiagnostic: async () => { throw new Error("listener"); },
      });
      a.recordUsage({ provider: "BAD", modelId: "m", usage: [] });
      const h = harness({ background: async () => { throw new Error("background"); }, onDiagnostic: async () => { throw new Error("listener"); } });
      h.sdk.recordUsage({ provider: "BAD", modelId: "m", usage: [] });
      h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
      await h.sdk.flush();
    })).toBe(0);
  });
});

describe("a refused key", () => {
  it("holds new events for a minute instead of throwing them away", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = harness({}, (n) => (n === 1 ? new Response("{}", { status: 403 }) : Response.json({ results: [] })));
    const cost = () => h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
    cost();
    await h.sdk.flush();
    for (let i = 0; i < 100; i++) cost();
    await h.sdk.flush();
    expect(h.sdk.diagnostics()).toMatchObject({ dropped: 1, queued: 100 });
    vi.setSystemTime(Date.now() + 61_000);
    await h.sdk.flush();
    expect(h.events).toHaveLength(100);
    expect(h.sdk.diagnostics()).toMatchObject({ dropped: 1, queued: 0 });
  });
});

describe("ids the application chose", () => {
  it("are replaced even when they look like ones the SDK makes up", async () => {
    const h = harness({ policy: { ...ALL_NAMED, customer: "anonymous", user: "anonymous" }, idSecret: SECRET });
    const own = "run_0f8fad5b-d9cb-469f-a165-70867728950e";
    h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }], eventId: own.replace("run", "evt") });
    h.sdk.recordActivity({ activityId: "a", executionId: own, outcome: "completed" });
    h.sdk.recordCost({ provider: "p", amount: "1", currency: "USD", sourceId: "p_0123456789abcdefghijkl" });
    await h.sdk.flush();
    expect(h.events).toHaveLength(3);
    expect(JSON.stringify(h.requests)).not.toMatch(/0f8fad5b|p_0123456789abcdefghijkl/);
  });
});
