import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAtomicUnit, type AtomicUnitOptions, type Mode, type ReportingPolicy } from "../src/index.js";
import { decodeModes, encodeModes, isMadeUp, isPseudonym, PRODUCT_ONLY, readPolicy, RECOMMENDED } from "../src/policy.js";
import { ALL_NAMED, harness, TEST_KEY } from "./support.js";

const SECRET = "s".repeat(40);
const policy = (over: Partial<ReportingPolicy> = {}): ReportingPolicy => ({ revision: 7, ...RECOMMENDED, ...over });
const productOnly: ReportingPolicy = { revision: 1, ...PRODUCT_ONLY };
const [FIRM, USER] = [randomUUID(), randomUUID()];
const cost = (h: ReturnType<typeof harness>) => h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
const sent = (h: ReturnType<typeof harness>) => h.requests.map((r) => r.body + JSON.stringify([...r.headers])).join("\n");
const one = async (o: AtomicUnitOptions, ctx: object) => {
  const h = harness(o);
  h.sdk.withContext(ctx, () => cost(h));
  await h.sdk.flush();
  return { h, e: h.usage()[0]! };
};

afterEach(() => vi.unstubAllEnvs());

/** Uses every method that can carry attribution, with a recognizable value in each place. */
async function everything(h: ReturnType<typeof harness>) {
  const { sdk } = h;
  const reply = { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "CANARY_ANSWER" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } };
  const client = sdk.wrapAnthropic(new Anthropic({ apiKey: "CANARY_PROVIDER_KEY", fetch: async () => Response.json(reply) }));
  const call = () => client.messages.create({ model: "claude-opus-5-5", max_tokens: 1, messages: [{ role: "user", content: "CANARY_PROMPT" }] });
  const who = { accountId: "CANARY_firm", accountName: "CANARY Firm Name", userId: "CANARY_user", userName: "CANARY Person" };
  const job = await sdk.withActivity({ ...who, featureId: "CANARY_feature", agentId: "CANARY_agent", agentName: "CANARY Agent Name", activityId: "CANARY_activity" }, async () => {
    await call();
    await sdk.withActivity({ agentId: "CANARY_agent2", activityId: "CANARY_activity2" }, call);
    sdk.recordCost({ provider: "mail", amount: "1", currency: "USD", sourceId: "charge_CANARY_firm_1", eventId: "evt_CANARY_user_1" });
    sdk.recordDriver({ metric: "seconds", quantity: 2 });
    return JSON.stringify(sdk.serializeContext());
  });
  await sdk.runWithContext(job, call);
  sdk.recordActivity({ ...who, activityId: "CANARY_by_hand", outcome: "failed" });
  sdk.recordRevenue({ accountId: "CANARY_firm", kind: "payment", amount: "9", currency: "USD", sourceId: "pay_1" });
  await expect(sdk.withActivity({ activityId: "CANARY_throws" }, async () => { throw new Error("CANARY_ERROR"); })).rejects.toThrow();
  sdk.withContext({ userId: "CANARY@example.com", userName: "CANARY@example.com" }, () => cost(h));
  await sdk.flush();
  return job;
}

const NAMES = { featureNames: { CANARY_feature: "CANARY Feature Name" }, agentNames: { CANARY_agent: "CANARY Fixed Agent" } };

describe("what leaves the application", () => {
  it("sends costs and nothing else when every dimension is off", async () => {
    const h = harness({ policy: productOnly, ...NAMES });
    const job = await everything(h);
    expect(sent(h) + job + JSON.stringify(h.problems)).not.toContain("CANARY");
    expect(h.names).toEqual([]);
    const allowed = ["schema_version", "event_id", "occurred_at", "environment", "execution_id", "event_type", "provider", "model_id", "operation", "usage", "usage_status", "conditions", "amount", "currency", "source_id", "metric", "quantity", "kind"];
    for (const e of h.events) expect(Object.keys(e).filter((k) => !allowed.includes(k))).toEqual([]);
    expect(h.events.filter((e) => e.event_type === "usage")).toHaveLength(4);
    expect(h.events.map((e) => e.event_type)).not.toContain("activity");
  });

  it.each([undefined, null, {}, "named", { ...policy(), user: "everything" }, { ...policy(), revision: 0 }, { customer: "named" }])("does the same when the policy is missing or wrong: %j", async (bad) => {
    const h = harness({ policy: bad as never, ...NAMES });
    await everything(h);
    expect(sent(h)).not.toContain("CANARY");
    expect(h.usage()).toHaveLength(4);
    expect(h.problems[0]!.code).toBe(bad === undefined ? "policy_missing" : "policy_invalid");
    expect(h.requests[0]!.headers.get("atomicunit-policy")).toBe("0 ddddd");
  });

  it("with the recommended policy, sends no customer or user name, and no id that says something", async () => {
    const h = harness({ policy: policy(), ...NAMES });
    const job = await everything(h);
    for (const text of [sent(h), job]) expect(text).not.toMatch(/CANARY.?(firm|user|person)/i);
    expect(h.names.map((n) => n.kind).sort()).toEqual(["agent", "feature"]);
    expect(h.usage()[0]!.attribution).toEqual({ customer: "readable_id", user: "readable_id" });
    expect(h.problems.map((p) => p.code)).toContain("identity_unresolved");
    expect(h.requests[0]!.headers.get("atomicunit-policy")).toBe("7 aannn");
  });

  it("mixes modes: named customer, no user, anonymous feature, named agent, no activity", async () => {
    const h = harness({ policy: policy({ customer: "named", user: "disabled", feature: "anonymous", agent: "named", activity: "disabled" }), idSecret: SECRET, ...NAMES });
    const job = await everything(h);
    for (const text of [sent(h), job]) expect(text).not.toMatch(/CANARY.?(user|person|feature|activity|by_hand|throws|firm_)/i);
    const [first] = h.usage();
    expect(first).toMatchObject({ account_id: expect.stringMatching(/^p_/), feature_id: expect.stringMatching(/^p_/), agent_id: "CANARY_agent" });
    expect(first).not.toHaveProperty("user_id");
    expect(first!.attribution).toBeUndefined();
    expect(h.names.map((n) => `${n.kind}:${n.name}`).sort()).toEqual(["account:CANARY Firm Name", "agent:CANARY Agent Name"]);
    expect(h.events.every((e) => !("parent_execution_id" in e))).toBe(true);
  });

  it("drops the links between agent runs when agents or activities are off, and keeps every cost", async () => {
    const totals = [];
    for (const over of [{}, { agent: "disabled" }, { activity: "disabled" }] as Partial<ReportingPolicy>[]) {
      const h = harness({ policy: policy(over) });
      await everything(h);
      totals.push(h.usage().length);
      expect(h.events.some((e) => e.parent_execution_id !== undefined)).toBe(Object.keys(over).length === 0);
    }
    expect(totals).toEqual([4, 4, 4]);
  });
});

describe("ids", () => {
  // What an outside reviewer tried on 0.5.1. The first, second and third were sent as they were.
  it.each([FIRM, "48213", "4915112345678900", "198765432", "01ARZ3NDEKTSV4RRFFQ69G5FAV", "507f1f77bcf86cd799439011", "acme"])("never sends %s itself under an anonymous choice", async (id) => {
    const without = await one({ policy: policy(), opaqueIds: true }, { accountId: id, userId: id });
    expect(sent(without.h)).not.toContain(id);
    expect(without.e.attribution).toEqual({ customer: "readable_id", user: "readable_id" });
    expect(without.h.problems.map((p) => p.code)).toContain("identity_unresolved");
    const { h, e } = await one({ policy: policy(), idSecret: SECRET }, { accountId: id, userId: id });
    expect(sent(h)).not.toContain(id);
    expect([isPseudonym(e.account_id!), isPseudonym(e.user_id!), h.problems]).toEqual([true, true, []]);
  });

  it("reads the secret from its variable, and an empty one is the same as none", async () => {
    const passed = (await one({ policy: policy(), idSecret: SECRET }, { accountId: FIRM })).e.account_id;
    vi.stubEnv("ATOMICUNIT_ID_SECRET", ` ${SECRET} `);
    expect((await one({ policy: policy() }, { accountId: FIRM })).e.account_id).toBe(passed);
    vi.stubEnv("ATOMICUNIT_ID_SECRET", "");
    expect((await one({ policy: policy() }, { accountId: FIRM })).e.account_id).toBeUndefined();
    expect((await one({ policy: ALL_NAMED }, { accountId: FIRM })).e.account_id).toBe(FIRM);
    vi.stubEnv("ATOMICUNIT_ID_SECRET", "short");
    expect((await one({ policy: policy() }, { accountId: FIRM })).e.account_id).toBeUndefined();
  });

  it("knows which event, run and charge ids can't contain anything", () => {
    for (const id of [`evt_${FIRM}`, `run_${FIRM}`, `validator_${FIRM}`, `validator_${FIRM}_34`, `p_${"a".repeat(22)}`]) expect([id, isMadeUp(id)]).toEqual([id, true]);
    for (const id of [FIRM, `inv_${FIRM}`, "run_1", `evt_${FIRM}_jane`, "ch_3Nx"]) expect([id, isMadeUp(id)]).toEqual([id, false]);
  });

  it("gives one person the same pseudonym in named and anonymous mode, and different ones per dimension and secret", async () => {
    const id = async (mode: Mode, idSecret: string, ctx: object) => (await one({ policy: policy({ customer: mode, user: mode }), idSecret }, ctx)).e;
    const named = await id("named", SECRET, { accountId: "acme", userId: "acme" });
    const anonymous = await id("anonymous", SECRET, { accountId: "acme", userId: "acme" });
    expect([anonymous.account_id, anonymous.user_id]).toEqual([named.account_id, named.user_id]);
    expect(named.account_id).not.toBe(named.user_id);
    expect((await id("anonymous", "t".repeat(40), { accountId: "acme" })).account_id).not.toBe(named.account_id);
  });

  it("leaves ids out when a secret is expected but missing or too short, and never sends the secret", async () => {
    for (const idSecret of [undefined, "", "short"]) {
      const { e, h } = await one({ policy: policy({ customer: "named" }), idSecret }, { accountId: FIRM, userId: USER });
      expect(sent(h)).not.toMatch(new RegExp(`${FIRM}|${USER}`));
      expect(e.attribution).toEqual({ customer: "readable_id", user: "readable_id" });
    }
    const { h } = await one({ policy: policy(), idSecret: SECRET }, { accountId: "a" });
    expect(sent(h)).not.toContain(SECRET);
  });

  it("keeps user 1 of one customer apart from user 1 of another, without giving the customer away", async () => {
    const o = { policy: policy({ customer: "disabled" }), userIdScope: "customer" as const, idSecret: SECRET };
    const a = await one(o, { accountId: FIRM, userId: 1 });
    const b = await one(o, { accountId: randomUUID(), userId: 1 });
    const again = await one(o, { accountId: FIRM, userId: 1 });
    expect(a.e.user_id).not.toBe(b.e.user_id);
    expect(a.e.user_id).toBe(again.e.user_id);
    expect(sent(a.h)).not.toContain(FIRM);
    expect((await one(o, { userId: 1 })).e.attribution).toEqual({ user: "no_customer" });
  });

  it("replaces every charge, event and run id the app chose, always with the same value, unless people are named", async () => {
    const say = async (o: AtomicUnitOptions) => {
      const h = harness(o);
      h.sdk.withContext({ accountId: "42", userId: "jane.roe" }, () => {
        h.sdk.recordCost({ provider: "p", amount: "1", currency: "USD", sourceId: "inv_ACME-CORP_2026-12", eventId: "e_JANE.ROE" });
        h.sdk.recordCost({ provider: "p", amount: "1", currency: "USD", sourceId: "inv_42_jr_2026" });
        h.sdk.recordActivity({ activityId: "x", outcome: "completed", executionId: "job_jane.roe_42" });
      });
      await h.sdk.flush();
      return h;
    };
    for (const o of [{ policy: policy({ customer: "disabled", user: "disabled" }) }, { policy: policy(), idSecret: SECRET }, { policy: ALL_NAMED, idSecret: SECRET }, { policy: policy({ customer: "named" }) }])
      expect(sent(await say(o))).not.toMatch(/acme|jane|inv_|job_|e_j/i);
    expect(sent(await say({ policy: ALL_NAMED }))).toMatch(/inv_ACME-CORP_2026-12.*inv_42_jr_2026.*job_jane\.roe_42/s);
  });

  it("leaves out a charge id without a secret, because it can't be replaced safely", async () => {
    const h = harness({ policy: productOnly });
    h.sdk.recordCost({ accountId: FIRM, provider: "p", amount: "1", currency: "USD", sourceId: `inv_${FIRM}` });
    h.sdk.recordUsage({ provider: "p", modelId: "m", usage: [{ metric: "calls", quantity: 1 }], eventId: `evt_${FIRM}` });
    await h.sdk.flush();
    expect(h.events).toEqual([]);
    expect(h.problems.map((p) => p.code)).toContain("reference_left_out");
    expect(h.sdk.diagnostics().dropped).toBe(2);
  });

  it("replaces a charge id that contains a hidden customer's id, always with the same value", async () => {
    const h = harness({ policy: productOnly, idSecret: SECRET });
    for (let i = 0; i < 2; i++) h.sdk.recordCost({ accountId: FIRM, provider: "p", amount: "1", currency: "USD", sourceId: `inv_${FIRM}` });
    h.sdk.recordCost({ accountId: FIRM, provider: "p", amount: "1", currency: "USD", sourceId: "inv_1" });
    await h.sdk.flush();
    const ids = h.events.map((e) => (e as { source_id: string }).source_id);
    expect(ids[0]).toBe(ids[1]);
    expect(isPseudonym(ids[2]!) && ids[2] !== ids[0]).toBe(true);
    expect(sent(h)).not.toContain(FIRM);
  });
});

describe("nothing there, or not known", () => {
  it("tells work without a user from a user that wasn't found", async () => {
    const h = harness({ policy: policy(), idSecret: SECRET });
    h.sdk.withContext({ accountId: null, userId: null, featureId: "refresh" }, () => cost(h));
    h.sdk.withContext({ accountId: FIRM, userId: null }, () => cost(h));
    h.sdk.withContext({ accountId: FIRM }, () => cost(h));
    h.sdk.withContext({ accountId: FIRM, userId: "not valid!" }, () => cost(h));
    await h.sdk.flush();
    expect(h.usage().map((e) => e.attribution)).toEqual([{ customer: "not_applicable", user: "not_applicable" }, { user: "not_applicable" }, undefined, { user: "invalid_id" }]);
  });

  it("never mentions a dimension that is off", async () => {
    const { e, h } = await one({ policy: productOnly }, { accountId: null, userId: "not valid!", featureId: null });
    expect(e).not.toHaveProperty("attribution");
    expect(h.problems).toEqual([]);
  });

  it("drops the user when the customer changes, even if customers aren't tracked", async () => {
    const h = harness({ policy: policy({ customer: "disabled", user: "named" }) });
    h.sdk.withContext({ accountId: FIRM, userId: USER }, () => {
      h.sdk.withContext({ accountId: randomUUID() }, () => cost(h));
      h.sdk.withContext({ accountId: FIRM }, () => cost(h));
    });
    await h.sdk.flush();
    expect(h.usage().map((e) => e.user_id)).toEqual([undefined, USER]);
  });
});

describe("queues", () => {
  const queued = (o: AtomicUnitOptions, ctx: object) => {
    const h = harness(o);
    return h.sdk.withActivity({ activityId: "enqueue", ...ctx }, () => JSON.stringify(h.sdk.serializeContext()));
  };
  const worked = async (o: AtomicUnitOptions, job: string) => {
    const h = harness(o);
    h.sdk.runWithContext(job, () => cost(h));
    await h.sdk.flush();
    return h.usage()[0]!;
  };

  it("carries ids and states, already through the policy, and doesn't change them again", async () => {
    const o = { policy: policy(), idSecret: SECRET };
    const job = queued(o, { accountId: "acme", userId: null, featureId: "docs" });
    expect(job).not.toContain("acme");
    const direct = (await one(o, { accountId: "acme" })).e.account_id;
    expect(await worked(o, job)).toMatchObject({ account_id: direct, feature_id: "docs", attribution: { user: "not_applicable" } });
  });

  it("applies a stricter policy to jobs that were already waiting", async () => {
    const job = queued({ policy: ALL_NAMED }, { accountId: "acme", userId: USER, featureId: "docs" });
    const off = await worked({ policy: productOnly }, job);
    expect(JSON.stringify(off)).not.toMatch(new RegExp(`acme|docs|enqueue|${USER}`));
    const anonymous = await worked({ policy: policy() }, job);
    expect(anonymous).toMatchObject({ feature_id: "docs", attribution: { customer: "readable_id", user: "readable_id" } });
    expect(JSON.stringify(anonymous)).not.toMatch(new RegExp(`acme|${USER}`));
  });

  it("puts jobs saved by an older SDK through the policy", async () => {
    const old = JSON.stringify({ v: 1, account_id: "acme", user_id: USER, feature_id: "docs", execution_id: "run_1" });
    const e = await worked({ policy: policy(), idSecret: SECRET }, old);
    expect(e).toMatchObject({ account_id: (await one({ policy: policy(), idSecret: SECRET }, { accountId: "acme" })).e.account_id });
    expect(isPseudonym(e.execution_id!)).toBe(true);
    expect(JSON.stringify(e)).not.toMatch(new RegExp(`acme|${USER}`));
  });

  it("ignores made-up states and fields", async () => {
    const e = await worked({ policy: policy() }, JSON.stringify({ v: 2, states: { user: "CANARY", evil: "x" }, name: "CANARY" }));
    expect(JSON.stringify(e)).not.toContain("CANARY");
  });
});

describe("settings", () => {
  const quiet = { endpoint: "https://x.test", silent: true, policy: ALL_NAMED };
  it("reads only ATOMICUNIT_ settings and atomicunit_ keys", () => {
    vi.stubEnv("ATOMICUNIT_INGESTION_KEY", TEST_KEY);
    expect(createAtomicUnit(quiet).diagnostics().enabled).toBe(true);
    vi.stubEnv("ATOMICUNIT_DISABLED", "1");
    expect(createAtomicUnit(quiet).diagnostics().enabled).toBe(false);
    vi.stubEnv("ATOMICUNIT_DISABLED", "");
    const other = createAtomicUnit({ ...quiet, ingestionKey: TEST_KEY.replace("atomicunit_", "other_") }).diagnostics();
    expect([other.enabled, other.lastProblem?.code]).toEqual([false, "key_rejected"]);
  });
});

it("reads and writes a policy the same way", () => {
  expect(decodeModes(encodeModes(RECOMMENDED))).toEqual(RECOMMENDED);
  expect([decodeModes("xxxxx"), decodeModes("nnnn"), decodeModes(null)]).toEqual([null, null, null]);
  expect(readPolicy(policy())).toEqual(policy());
});
