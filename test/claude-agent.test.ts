import { describe, expect, it } from "vitest";
import { accepts } from "./rules.js";
import { harness, metrics, type Harness } from "./support.js";

/**
 * The Claude Agent SDK starts a program of 200 MB, so it isn't installed for these tests. The messages have the shapes
 * and the totals that version 0.3.358 really gave, against an imitation of Anthropic's API.
 */

type Msg = Record<string, unknown>;
type Count = [input: number, read: number, write: number, output: number];
const MODEL = "claude-sonnet-5-6";
let n = 0;
const init = (key = "ANTHROPIC_API_KEY", session = "s1"): Msg => ({ type: "system", subtype: "init", session_id: session, apiKeySource: key, model: MODEL });
const usageOf = ([i, r, w, o]: Count): Msg => ({ input_tokens: i, cache_read_input_tokens: r, cache_creation_input_tokens: w, cache_creation: { ephemeral_5m_input_tokens: w, ephemeral_1h_input_tokens: 0 }, output_tokens: o, service_tier: "standard" });
const says = (c: Count, { model = MODEL, parent = null as string | null, id = `msg_${++n}` } = {}): Msg => ({ type: "assistant", parent_tool_use_id: parent, message: { id, model, content: [{ type: "text", text: "SECRET" }], usage: usageOf([c[0], c[1], c[2], 1]) } });
const total = ([i, r, w, o]: Count, over: Msg = {}): Msg => ({ inputTokens: i, cacheReadInputTokens: r, cacheCreationInputTokens: w, cacheCreationEphemeral5mInputTokens: w, cacheCreationEphemeral1hInputTokens: 0, outputTokens: o, webSearchRequests: 0, costUSD: 1, canonicalModel: MODEL, provider: "firstParty", ...over });
const result = (main: Count, modelUsage: Msg, session = "s1", over: Msg = {}): Msg => ({ type: "result", subtype: "success", session_id: session, result: "SECRET", total_cost_usd: 1, usage: usageOf(main), modelUsage, ...over });

/** As the real one: `for await` reads a generator inside, and next() reads the same one. */
class FakeQuery {
  closed = false;
  private inner: AsyncGenerator<Msg, void>;
  constructor(messages: (Msg | Error)[]) {
    this.inner = (async function* () {
      for (const m of messages) {
        if (m instanceof Error) throw m;
        yield m;
      }
    })();
  }
  next() { return this.inner.next(); }
  return() { return this.inner.return(); }
  throw(e: unknown) { return this.inner.throw(e); }
  [Symbol.asyncIterator]() { return this.inner; }
  close() { this.closed = true; }
}
type Params = { prompt: string; options?: Msg };
const agent = (...runs: (Msg | Error)[][]) => (_p: Params) => new FakeQuery(runs.shift()!);
const read = async (q: AsyncIterable<Msg>, until?: string) => {
  const got: unknown[] = [];
  for await (const m of q) {
    got.push(m.type);
    if (m.type === until) break;
  }
  return got;
};
async function recorded(h: Harness) {
  await h.sdk.flush();
  expect(h.requests.map((r) => r.body).join()).not.toMatch(/SECRET/);
  expect(h.problems).toEqual([]);
  for (const e of h.events) expect(accepts(e), JSON.stringify(e)).toEqual([]);
  return h.usage().map((e) => ({ model: e.model_id, status: e.usage_status, ...(e.usage_status_reason ? { reason: e.usage_status_reason } : {}), platform: e.conditions?.platform, ...(e.conditions?.requests ? { requests: e.conditions.requests } : {}), ...metrics(e) }));
}
const row = ([i, r, w, o]: Count, over: Msg = {}) => ({ model: MODEL, status: "complete", platform: "first_party", input_uncached_tokens: i, input_cache_read_tokens: r, input_cache_write_5m_tokens: w, output_tokens: o, ...over });

describe("wrapClaudeAgent", () => {
  it("records a turn, for whoever it was asked for, and changes nothing", async () => {
    const h = harness();
    const bare = agent([init(), says([10, 20, 5, 7]), result([10, 20, 5, 7], { [MODEL]: total([10, 20, 5, 7]) })]);
    const query = h.sdk.wrapClaudeAgent(bare);
    expect(h.sdk.wrapClaudeAgent(bare)).toBe(query);
    const q = h.sdk.withContext({ accountId: "acme" }, () => query({ prompt: "SECRET" }));
    expect(q).toBeInstanceOf(FakeQuery);
    expect(await read(q)).toEqual(["system", "assistant", "result"]);
    expect(await recorded(h)).toEqual([row([10, 20, 5, 7])]);
    expect(h.usage()[0]).toMatchObject({ provider: "anthropic", operation: "agent.query", account_id: "acme" });
  });

  it("records it once when read with next(), and when next() and for await are mixed", async () => {
    const h = harness();
    const run = () => [init(), says([10, 20, 5, 7]), result([10, 20, 5, 7], { [MODEL]: total([10, 20, 5, 7]) })];
    const query = h.sdk.wrapClaudeAgent(agent(run(), run()));
    const a = query({ prompt: "x" });
    while (!(await a.next()).done);
    const b = query({ prompt: "x" });
    await b.next();
    await read(b);
    expect(await recorded(h)).toEqual([row([10, 20, 5, 7]), row([10, 20, 5, 7])]);
  });

  it("records each turn's own part of totals that grow, and subagents by model", async () => {
    const h = harness();
    const haiku = "claude-haiku-5-5";
    const query = h.sdk.wrapClaudeAgent(agent([
      init(), says([10, 20, 5, 7]), says([1, 2, 3, 4], { model: haiku, parent: "toolu_1" }), says([30, 0, 0, 7]),
      result([40, 20, 5, 14], { [MODEL]: total([40, 20, 5, 14]), [haiku]: total([1, 2, 3, 4], { canonicalModel: haiku }) }),
      init(), says([9, 9, 9, 9]), result([9, 9, 9, 9], { [MODEL]: total([49, 29, 14, 23]), [haiku]: total([1, 2, 3, 4], { canonicalModel: haiku }) }),
    ]));
    await read(query({ prompt: "x" }));
    expect(await recorded(h)).toEqual([row([40, 20, 5, 14], { requests: 2 }), row([1, 2, 3, 4], { model: haiku }), row([9, 9, 9, 9])]);
  });

  it("doesn't count what a resumed, continued or forked session used before", async () => {
    const h = harness();
    const turn = (before: number, session: string) => [init(undefined, session), says([10, 20, 5, 7]), result([10, 20, 5, 7], { [MODEL]: total([before + 10, before + 20, before + 5, before + 7]) }, session)];
    const query = h.sdk.wrapClaudeAgent(agent(turn(0, "s1"), [init(), says([1, 1, 1, 1]), result([1, 1, 1, 1], { [MODEL]: total([11, 21, 6, 8]) })],
      [init(), says([2, 2, 2, 2]), result([2, 2, 2, 2], { [MODEL]: total([13, 23, 8, 10]) })], [init(undefined, "s2"), says([3, 3, 3, 3]), result([3, 3, 3, 3], { [MODEL]: total([14, 24, 9, 11]) }, "s2")]));
    await read(query({ prompt: "x" }));
    await read(query({ prompt: "x", options: { resume: "s1" } }));
    await read(query({ prompt: "x", options: { continue: true } }));
    await read(query({ prompt: "x", options: { resume: "s1", forkSession: true } }));
    // The fork's earlier totals are s1's last ones, which are larger than its own say: only what is sure is recorded.
    expect(await recorded(h)).toEqual([row([10, 20, 5, 7]), row([1, 1, 1, 1]), row([2, 2, 2, 2]), row([3, 3, 3, 3], { status: "partial", reason: "resumed_session" })]);
  });

  it("records only the main conversation of a session another process went on with", async () => {
    const h = harness();
    const query = h.sdk.wrapClaudeAgent(agent(
      [init(), says([5, 5, 5, 5]), result([5, 5, 5, 5], { [MODEL]: total([1005, 1005, 1005, 1005]) })],
      // Between these two, another server used 100 of each.
      [init(), says([5, 5, 5, 5]), result([5, 5, 5, 5], { [MODEL]: total([1110, 1110, 1110, 1110]) }), init(), says([2, 2, 2, 2]), result([2, 2, 2, 2], { [MODEL]: total([1112, 1112, 1112, 1112]) })],
    ));
    await read(query({ prompt: "x", options: { resume: "s1" } }));
    await read(query({ prompt: "x", options: { resume: "s1" } }));
    const part = row([5, 5, 5, 5], { status: "partial", reason: "resumed_session" });
    expect(await recorded(h)).toEqual([part, part, row([2, 2, 2, 2])]);
  });

  it("begins again when the totals do, as after /clear", async () => {
    const h = harness();
    await read(h.sdk.wrapClaudeAgent(agent([init(), says([50, 50, 50, 50]), result([50, 50, 50, 50], { [MODEL]: total([50, 50, 50, 50]) }), init(), says([3, 3, 3, 3]), result([3, 3, 3, 3], { [MODEL]: total([3, 3, 3, 3]) })]))({ prompt: "x" }));
    expect(await recorded(h)).toEqual([row([50, 50, 50, 50]), row([3, 3, 3, 3])]);
  });

  it("gives list prices only to calls paid with a key at Anthropic's own address", async () => {
    const h = harness();
    const run = (key: string, provider = "firstParty") => [init(key), says([1, 1, 1, 1]), result([1, 1, 1, 1], { [`${MODEL}[1m]`]: total([1, 1, 1, 1], { provider, canonicalModel: undefined }) })];
    const query = h.sdk.wrapClaudeAgent(agent(run("none"), run("ANTHROPIC_API_KEY", "bedrock"), run("ANTHROPIC_API_KEY"), run("/login managed key")));
    await read(query({ prompt: "x" }));
    await read(query({ prompt: "x" }));
    await read(query({ prompt: "x", options: { env: { ANTHROPIC_BASE_URL: "https://proxy.test" } } }));
    await read(query({ prompt: "x", options: { env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } } }));
    expect((await recorded(h)).map((e) => [e.model, e.platform])).toEqual([[MODEL, "other"], [MODEL, "other"], [MODEL, "other"], [MODEL, "first_party"]]);
  });

  it("records the input of a turn that is stopped, failed or closed, and nothing after a finished one", async () => {
    const h = harness();
    const id = "msg_same";
    const done = [init(), says([1, 1, 1, 1]), result([1, 1, 1, 1], { [MODEL]: total([1, 1, 1, 1]) })];
    const query = h.sdk.wrapClaudeAgent(agent([init(), says([4, 5, 6, 0], { id }), says([4, 5, 6, 0], { id })], [init(), says([4, 5, 6, 0]), new Error("aborted")], [init(), says([4, 5, 6, 0]), says([1, 0, 0, 0])], [init(), new Error("killed")], done, done));
    await read(query({ prompt: "x" }), "assistant");
    await expect(read(query({ prompt: "x" }))).rejects.toThrow("aborted");
    const closed = query({ prompt: "x" });
    await closed.next();
    await closed.next();
    closed.close();
    expect(closed.closed).toBe(true);
    await expect(read(query({ prompt: "x" }))).rejects.toThrow("killed");
    await read(query({ prompt: "x" }), "result");
    const part = { model: MODEL, status: "partial", reason: "stream_interrupted", platform: "first_party", input_uncached_tokens: 4, input_cache_read_tokens: 5, input_cache_write_5m_tokens: 6 };
    expect(await recorded(h)).toEqual([part, part, part, { model: "unknown", status: "unknown", reason: "stream_interrupted", platform: "first_party" }, row([1, 1, 1, 1])]);
  });

  it("records nothing when nobody is signed in", async () => {
    const h = harness();
    const words = { type: "assistant", parent_tool_use_id: null, message: { id: "u", model: "<synthetic>", content: [], usage: usageOf([0, 0, 0, 0]) } };
    await read(h.sdk.wrapClaudeAgent(agent([init("none"), words, result([0, 0, 0, 0], {})]))({ prompt: "x" }));
    await expect(read(h.sdk.wrapClaudeAgent(agent([init("none"), words, new Error("Not logged in")]))({ prompt: "x" }))).rejects.toThrow("Not logged in");
    expect(await recorded(h)).toEqual([]);
  });

  it("records queries of a program started ahead with startup()", async () => {
    const h = harness();
    const startup = h.sdk.wrapClaudeAgent(async (_p: { options?: Msg }) => ({ query: (_prompt: string) => new FakeQuery([init(), says([1, 1, 1, 1]), result([1, 1, 1, 1], { [MODEL]: total([1, 1, 1, 1]) })]), close() {} }));
    await read((await startup({})).query("SECRET"));
    expect(await recorded(h)).toEqual([row([1, 1, 1, 1])]);
  });

  it("counts web searches, and says when it is given something else", async () => {
    const h = harness();
    await read(h.sdk.wrapClaudeAgent(agent([init(), says([1, 1, 1, 1]), result([1, 1, 1, 1], { [MODEL]: total([1, 1, 1, 1], { webSearchRequests: 2 }) })]))({ prompt: "x" }));
    expect(await recorded(h)).toEqual([row([1, 1, 1, 1], { web_search_requests: 2 })]);
    const thing = {};
    expect(h.sdk.wrapClaudeAgent(thing)).toBe(thing);
    expect(h.problems.map((p) => p.code)).toEqual(["adapter_unsupported"]);
  });
});
