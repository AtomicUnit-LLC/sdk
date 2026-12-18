// Weaknesses found by reviewing 0.5.0 as a careful customer would. Six of these tests fail on that version; the others guard the fixes.
import { createHmac } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import { harness, TEST_KEY } from "./support.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const one = (h: ReturnType<typeof harness>) => h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });

describe("errors the application forgot about", () => {
  /** How many unhandled failures Node reports while `fn` runs. */
  async function unhandled(fn: () => unknown): Promise<number> {
    const before = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    const seen = vi.fn();
    process.on("unhandledRejection", seen);
    try {
      void fn();
      await wait(50);
    } finally {
      process.off("unhandledRejection", seen);
      for (const l of before) process.on("unhandledRejection", l);
    }
    return seen.mock.calls.length;
  }
  const refuse = (async () => Response.json({ type: "error", error: { type: "invalid_request_error", message: "bad" } }, { status: 400 })) as typeof fetch;
  const claude = () => new Anthropic({ apiKey: "fake", maxRetries: 0, fetch: refuse });
  const gpt = () => new OpenAI({ apiKey: "fake", maxRetries: 0, fetch: refuse });
  const ask = { model: "m", max_tokens: 1, messages: [] };

  it("are still reported by Node, once, as without the SDK", async () => {
    const h = harness();
    expect(await unhandled(() => void claude().messages.create(ask))).toBe(1);
    expect(await unhandled(() => void h.sdk.wrapAnthropic(claude()).messages.create(ask))).toBe(1);
    expect(await unhandled(() => void h.sdk.wrapOpenAI(gpt()).chat.completions.create(ask))).toBe(1);
    expect(await unhandled(() => void h.sdk.withActivity({ activityId: "a" }, async () => { throw new Error("lost"); }))).toBe(1);
    expect(await unhandled(() => void h.sdk.withActivity({ activityId: "a" }, () => h.sdk.wrapAnthropic(claude()).messages.create(ask)))).toBe(1);
    await h.sdk.flush();
    // A provider call nobody reads is never parsed, so its end isn't seen.
    expect(h.events.filter((e) => e.event_type === "activity")).toMatchObject([{ outcome: "failed" }]);
  });

  it("are not reported when the application handles them, however it does", async () => {
    const h = harness();
    const c = h.sdk.wrapAnthropic(claude());
    expect(await unhandled(async () => {
      await c.messages.create(ask).catch(() => {});
      await c.messages.create(ask).withResponse().catch(() => {});
      await c.messages.create(ask).asResponse().catch(() => {});
      await h.sdk.withActivity({ activityId: "a" }, () => c.messages.create(ask)).catch(() => {});
      await h.sdk.withActivity({ activityId: "a" }, async () => { throw new Error("mine"); }).catch(() => {});
    })).toBe(0);
  });

  it("leaves withResponse() on a call returned from an activity, and records both", async () => {
    const h = harness();
    const c = h.sdk.wrapAnthropic(new Anthropic({ apiKey: "fake", fetch: (async () => Response.json({ type: "message", model: "m", content: [], usage: { input_tokens: 3, output_tokens: 2 } })) as typeof fetch }));
    const { data, response } = await h.sdk.withActivity({ activityId: "a" }, () => c.messages.create(ask)).withResponse();
    expect([data.usage.input_tokens, response.status]).toEqual([3, 200]);
    await h.sdk.flush();
    expect(h.events.map((e) => e.event_type)).toEqual(["usage", "activity"]);
  });
});

describe("while the service hangs", () => {
  it("holds at most maxQueueSize events and 10 requests, and delivers the rest afterwards", async () => {
    let open = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({ maxQueueSize: 3_000 }, async () => {
      peak = Math.max(peak, ++open);
      await gate;
      open--;
      return Response.json({ results: [] });
    });
    for (let i = 0; i < 10_000; i++) one(h);
    await wait(20);
    expect(open).toBe(10);
    expect(h.sdk.diagnostics()).toMatchObject({ queued: 1_000, dropped: 7_000 });
    expect(h.problems.some((p) => p.code === "queue_full")).toBe(true);
    release();
    await h.sdk.flush();
    expect(peak).toBe(10);
    expect(h.usage()).toHaveLength(3_000);
    expect(new Set(h.usage().map((e) => e.event_id)).size).toBe(3_000);
    for (let i = 0; i < 3_000; i++) one(h);
    await h.sdk.flush();
    expect(h.usage()).toHaveLength(6_000);
  });

  it("frees the room again when deliveries fail", async () => {
    const h = harness({ maxQueueSize: 400 }, () => new Response(null, { status: 400 }));
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 400; i++) one(h);
      await h.sdk.flush();
    }
    expect(h.problems.some((p) => p.code === "queue_full")).toBe(false);
    expect(h.sdk.diagnostics()).toMatchObject({ queued: 0, dropped: 1_200 });
  });
});

describe("ids that aren't sent", () => {
  const hidden = { revision: 1, customer: "disabled", user: "disabled", feature: "named", agent: "named", activity: "named" } as const;
  const charge = async (options: Parameters<typeof harness>[0]) => {
    const h = harness({ policy: hidden, ...options });
    h.sdk.withContext({ userId: "user_48213" }, () => h.sdk.recordCost({ provider: "mail", amount: "1", currency: "USD", sourceId: "charge_user_48213" }));
    await h.sdk.flush();
    return (h.events[0] as { source_id: string } | undefined)?.source_id;
  };

  it("can't be found by trying, and repeats are still recognized", async () => {
    const guess = (key: string) => `p_${createHmac("sha256", key).update("atomicunit:v1:reference:0::charge_user_48213").digest("base64url").slice(0, 22)}`;
    // Without a secret, anything it could be replaced with could be found by trying, also with the key.
    expect(await charge({})).toBeUndefined();
    // With a secret it is the same each time, also after the key is replaced.
    const idSecret = "s".repeat(32);
    expect(await charge({ idSecret })).toBe(guess(idSecret));
    expect(await charge({ idSecret, ingestionKey: TEST_KEY.replace("0", "1") })).toBe(guess(idSecret));
  });

  it("aren't put into a user's id without a secret", async () => {
    const user = async (customer: "named" | "anonymous" | "disabled", accountId: string, options = {}) => {
      const h = harness({ policy: { ...hidden, customer, user: "named" }, userIdScope: "customer", ...options });
      h.sdk.withContext({ accountId, userId: "7" }, () => one(h));
      await h.sdk.flush();
      return h.events[0]!.user_id;
    };
    expect(await user("disabled", "acme")).toBeUndefined();
    expect(await user("disabled", "1204")).toBeUndefined();
    expect(await user("disabled", "0b5c2a52-4f0c-4b8e-9d0a-2f1f3f0f6c11")).toBeUndefined();
    expect(await user("anonymous", "acme")).toBeUndefined();
    expect(await user("named", "acme")).toMatch(/^p_/);
    expect(await user("disabled", "acme", { idSecret: "s".repeat(32) })).toMatch(/^p_/);
  });
});

describe("answers from the service", () => {
  it("are read only up to a limit, and the events still count as delivered", async () => {
    let chunks = 0;
    const h = harness({}, () => new Response(new ReadableStream({ pull: (c) => (++chunks > 300 ? c.close() : c.enqueue(new Uint8Array(1_000_000).fill(32))) }), { status: 200 }));
    one(h);
    await h.sdk.flush();
    expect(chunks).toBeLessThan(6);
    expect(h.sdk.diagnostics()).toMatchObject({ delivered: 1, dropped: 0 });
  });

  it("can't break anything or write extra lines into the log", async () => {
    for (const body of ["null", "[]", "{", '{"results":5}', '{"results":[null,7]}']) {
      const h = harness({}, () => new Response(body, { status: 200 }));
      one(h);
      await h.sdk.flush();
      expect(h.sdk.diagnostics()).toMatchObject({ delivered: 1, queued: 0 });
    }
    const h = harness({}, () => Response.json({ results: [{ index: 0, status: "rejected", code: "x", message: `a\nERROR fake line\u001b[31m${"y".repeat(5_000)}` }] }));
    one(h);
    await h.sdk.flush();
    const { message } = h.problems.at(-1)!;
    expect(message).not.toMatch(/[\n\u001b]/);
    expect(message.length).toBeLessThan(300);
  });
});
