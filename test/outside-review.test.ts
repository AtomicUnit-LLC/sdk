// What an outside review of 0.5.1 found, apart from ids, which are in policy.test.ts.
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { createAtomicUnit } from "../src/index.js";
import { harness, TEST_KEY } from "./support.js";

const one = (a: ReturnType<typeof harness>["sdk"]) => a.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
const timed = async (fn: () => Promise<unknown>) => {
  const from = Date.now();
  await fn();
  return Date.now() - from;
};

describe("flush() gives up in time", () => {
  it("when the service never answers, and says so", async () => {
    const h = harness({}, () => new Promise<Response>(() => {}));
    one(h.sdk);
    expect(await timed(() => h.sdk.flush({ timeoutMs: 100 }))).toBeLessThan(400);
    expect(h.problems).toMatchObject([{ code: "flush_timeout", count: 1 }]);
    for (const timeoutMs of [0, 1]) expect(await timed(() => h.sdk.flush({ timeoutMs }))).toBeLessThan(200);
  });

  it("after 5 seconds unless told otherwise, also with a senseless limit", async () => {
    const h = harness({ timeoutMs: 60_000 }, () => new Promise<Response>(() => {}));
    one(h.sdk);
    const [plain, nonsense] = await Promise.all([timed(() => h.sdk.flush()), timed(() => h.sdk.flush({ timeoutMs: Number.NaN }))]);
    for (const ms of [plain, nonsense]) expect(ms > 4_900 && ms < 5_600, String(ms)).toBe(true);
  }, 10_000);

  it("and frees the room when the service refuses twice and then never finishes its answer", async () => {
    let n = 0;
    const listen: RequestListener = (req, res) => {
      req.resume().on("end", () => {
        if (++n < 3) return void res.writeHead(429).end();
        res.writeHead(200, { "content-type": "application/json" }).write("{");
      });
    };
    const server = createServer(listen);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const a = createAtomicUnit({ silent: true, ingestionKey: TEST_KEY, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, timeoutMs: 300 });
    one(a);
    expect(await timed(() => a.flush())).toBeLessThan(2_500);
    expect(n).toBe(3);
    const d = a.diagnostics();
    expect([d.queued, d.delivered + d.dropped]).toEqual([0, 1]);
    server.closeAllConnections();
    server.close();
  });

  it("without reporting anything when all is delivered", async () => {
    const h = harness();
    one(h.sdk);
    await h.sdk.flush();
    await h.sdk.flush();
    expect([h.usage().length, h.problems]).toEqual([1, []]);
  });
});

describe("costs that would go missing are shown", () => {
  const reply = (async () => Response.json({ type: "message", model: "m", content: [], choices: [{ message: { content: "{}", role: "assistant" }, finish_reason: "stop", index: 0 }], usage: { input_tokens: 3, output_tokens: 2, prompt_tokens: 3, completion_tokens: 2 } })) as typeof fetch;
  const ask = { model: "m", max_tokens: 1, messages: [] };
  const seen = (h: ReturnType<typeof harness>) => h.events.map((e) => (e.event_type === "usage" ? (e.usage_status_reason ?? e.usage_status) : e.event_type === "activity" ? e.outcome : e.event_type));

  it("when the app reads the response itself, once, for both providers and inside an activity", async () => {
    const h = harness();
    const claude = h.sdk.wrapAnthropic(new Anthropic({ apiKey: "x", fetch: reply }));
    const gpt = h.sdk.wrapOpenAI(new OpenAI({ apiKey: "x", fetch: reply }));
    expect((await (await claude.messages.create(ask).asResponse()).json() as { model: string }).model).toBe("m");
    await gpt.chat.completions.create(ask).asResponse();
    await gpt.chat.completions.parse(ask).asResponse();
    const p = claude.messages.create(ask);
    await Promise.all([p.asResponse(), p.asResponse()]);
    await h.sdk.withActivity({ activityId: "a" }, () => claude.messages.create(ask)).asResponse();
    await h.sdk.flush();
    expect(seen(h)).toEqual(["raw_response", "raw_response", "raw_response", "raw_response", "raw_response", "completed"]);
  });

  it("but not when it uses withResponse(), which is measured", async () => {
    const h = harness();
    const claude = h.sdk.wrapAnthropic(new Anthropic({ apiKey: "x", fetch: reply }));
    const gpt = h.sdk.wrapOpenAI(new OpenAI({ apiKey: "x", fetch: reply }));
    await claude.messages.create(ask).withResponse();
    await gpt.chat.completions.create(ask).withResponse();
    await gpt.chat.completions.parse(ask).withResponse();
    await h.sdk.withActivity({ activityId: "a" }, () => claude.messages.create(ask)).withResponse();
    await h.sdk.flush();
    expect(seen(h)).toEqual(["complete", "complete", "complete", "complete", "completed"]);
  });

  it("when two AtomicUnit clients wrap one provider client, but not when one wraps it twice", async () => {
    const [first, second] = [harness(), harness()];
    const c = new Anthropic({ apiKey: "x", fetch: reply });
    first.sdk.wrapAnthropic(first.sdk.wrapAnthropic(c));
    expect(first.problems).toEqual([]);
    second.sdk.wrapAnthropic(c);
    expect(second.problems.map((p) => p.code)).toContain("already_wrapped");
    await c.messages.create(ask);
    await Promise.all([first.sdk.flush(), second.sdk.flush()]);
    expect([first.usage().length, second.usage().length]).toEqual([1, 0]);
  });
});

it("never throws, whatever is left out", () => {
  const h = harness();
  const a = h.sdk as unknown as Record<string, (x?: unknown) => unknown>;
  for (const m of ["recordUsage", "recordCost", "recordDriver", "recordActivity", "recordRevenue", "wrapAnthropic", "wrapOpenAI"]) for (const x of [undefined, null, 5, "x", {}]) expect(() => a[m]!(x), `${m}(${String(x)})`).not.toThrow();
  expect(() => createAtomicUnit(null as never)).not.toThrow();
});

it("refuses an address that only looks local, or has a user name in it", () => {
  for (const endpoint of ["http://localhost:80@other.test", "https://me@other.test", "https://me:pw@other.test", "http://other.test"]) expect([endpoint, harness({ endpoint }).sdk.diagnostics().enabled]).toEqual([endpoint, false]);
  for (const endpoint of ["http://localhost:4100", "http://127.0.0.1:1", "https://other.test"]) expect([endpoint, harness({ endpoint }).sdk.diagnostics().enabled]).toEqual([endpoint, true]);
});
