import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "./support.js";

/**
 * Cloudflare Workers as the SDK sees them: `waitUntil` belongs to the running request, and outside one it throws.
 * The real runtime was tried by hand; see docs/status.md.
 */
let work: Promise<unknown>[] | undefined;
const modules = { waitUntil: (p: Promise<unknown>) => {
  if (!work) throw new Error("Illegal invocation");
  work.push(p);
} };
const found = vi.fn((id: string) => (id === "cloudflare:workers" ? modules : undefined));

beforeEach(() => {
  work = [];
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
  vi.stubGlobal("process", Object.assign(Object.create(process), { getBuiltinModule: found }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  work = undefined;
});

const cost = (h: Harness, accountId: string) =>
  h.sdk.withContext({ accountId }, () => h.sdk.recordCost({ provider: "exa", amount: "0.01", currency: "USD", sourceId: `s-${accountId}` }));
const customers = (h: Harness) => h.events.map((e) => (e as { account_id?: string | null }).account_id);

describe("on Cloudflare Workers", () => {
  it("sends by itself after the answer, several costs in one request", async () => {
    const h = harness({ flushIntervalMs: 20 });
    cost(h, "a");
    cost(h, "b");
    expect(h.requests).toHaveLength(0);
    expect(work).toHaveLength(2);
    await Promise.all(work!);
    expect(customers(h)).toEqual(["a", "b"]);
    expect(h.requests).toHaveLength(1);
    expect(h.problems).toEqual([]);
  });

  it("isn't held up by a request that ended before its work was done", async () => {
    const tasks: (() => Promise<void>)[] = [];
    const h = harness({ flushIntervalMs: 5, background: (t) => void tasks.push(t) });
    cost(h, "a"); // Its task never runs.
    cost(h, "b");
    await tasks[1]!();
    expect(customers(h)).toEqual(["a", "b"]);
    cost(h, "c");
    await tasks[2]!();
    expect(customers(h)).toEqual(["a", "b", "c"]);
  });

  it("doesn't let flush() wait for what another request is sending", async () => {
    const answers: (() => void)[] = [];
    const h = harness({ flushIntervalMs: 0 }, (n) => (n === 1 ? new Promise((r) => answers.push(() => r(Response.json({ results: [] })))) : Response.json({ results: [] })));
    cost(h, "a");
    await vi.waitFor(() => expect(h.requests).toHaveLength(1));
    await h.sdk.flush({ timeoutMs: 50 });
    expect(h.problems).toEqual([]);
    answers[0]!();
    await Promise.all(work!);
    expect(customers(h)).toEqual(["a"]);
  });

  it("gives up in flush() in time, and says so", async () => {
    const h = harness({ background: () => {} }, () => new Promise(() => {}));
    cost(h, "a");
    const from = Date.now();
    await h.sdk.flush({ timeoutMs: 30 });
    expect(Date.now() - from).toBeLessThan(1_000);
    expect(h.problems.map((p) => p.code)).toEqual(["flush_timeout"]);
  });

  it("keeps a cost recorded outside a request for the next one, and never throws", async () => {
    const h = harness({ flushIntervalMs: 5 });
    work = undefined;
    cost(h, "a");
    work = [];
    cost(h, "b");
    await Promise.all(work);
    expect(customers(h)).toEqual(["a", "b"]);
  });

  it("says what to do where Cloudflare's module can't be reached", async () => {
    found.mockReturnValue(undefined);
    const h = harness();
    expect(h.problems.map((p) => p.code)).toEqual(["no_background_delivery"]);
    cost(h, "a");
    await h.sdk.flush();
    expect(customers(h)).toEqual(["a"]);
    found.mockImplementation((id) => (id === "cloudflare:workers" ? modules : undefined));
  });
});

it("never follows a redirect, in a way every host accepts", async () => {
  vi.unstubAllGlobals();
  const seen: (RequestInit | undefined)[] = [];
  const h = harness({ fetch: (async (_: string, init?: RequestInit) => {
    seen.push(init);
    return new Response(null, { status: 307, headers: { location: "https://elsewhere.test" } });
  }) as typeof fetch });
  cost(h, "a");
  await h.sdk.flush();
  expect(seen.map((i) => i!.redirect)).toEqual(["manual"]);
  expect(h.problems[0]).toMatchObject({ code: "delivery_failed", message: "AtomicUnit refused a batch (HTTP 307)." });
});
