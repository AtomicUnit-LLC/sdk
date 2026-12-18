import { afterEach, expect, it, vi } from "vitest";
import { createAtomicUnit, type AtomicUnit, type AtomicUnitOptions } from "../src/index.js";
import { ALL_NAMED, harness, TEST_KEY } from "./support.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const work = (a: AtomicUnit) => a.withActivity({ accountId: "firm_1", accountName: "Acme", userId: "CANARY", featureId: "brief", activityId: "write" }, () =>
  a.recordUsage({ provider: "tavily", modelId: "search", usage: [{ metric: "calls", quantity: 2 }], occurredAt: "2026-12-14T00:00:00Z" }));
const policy = { ...ALL_NAMED, user: "disabled" as const };
/** Random ids and the moment differ between any two runs. */
const steady = (body: string) => JSON.parse(body.replace(/(run|evt|name)_[0-9a-f-]{36}/g, "$1").replace(/"occurred_at":\s*"[^"]+"/g, '"occurred_at":""')) as unknown;

/** Everything printed by an SDK in a dry run, with any network call failing the test. */
async function dry(options: AtomicUnitOptions, use = work) {
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network used"));
  const print = vi.spyOn(console, "warn").mockImplementation(() => {});
  const a = createAtomicUnit({ silent: true, ...options });
  use(a);
  await a.flush();
  expect(network).not.toHaveBeenCalled();
  return { a, shown: print.mock.calls.map((c) => String(c[0])) };
}

it("shows the very request that would be sent, without the key, and sends nothing", async () => {
  const real = harness({ policy });
  work(real.sdk);
  await real.sdk.flush();
  const own = vi.fn();
  const { a, shown } = await dry({ dryRun: true, policy, ingestionKey: TEST_KEY, endpoint: "https://ingest.test", fetch: own as never });
  expect(own).not.toHaveBeenCalled();
  expect(shown).toHaveLength(1);
  const [head, body] = [shown[0]!.slice(0, shown[0]!.indexOf("\n\n")), shown[0]!.slice(shown[0]!.indexOf("\n\n"))];
  expect(real.requests).toHaveLength(1);
  expect(steady(body)).toEqual(steady(real.requests[0]!.body));
  expect(head).toContain(`POST ${real.requests[0]!.url}`);
  for (const [k, v] of real.requests[0]!.headers) if (k !== "authorization") expect(head).toContain(`${k}: ${v}`);
  expect(shown[0]).toContain("Acme");
  expect(shown[0]).not.toContain("CANARY");
  expect(shown[0]).not.toContain(TEST_KEY);
  expect(a.diagnostics()).toMatchObject({ enabled: false, dryRun: true, queued: 0, delivered: 0 });
});

it("works from the variable alone, without a key, and says that nothing is recorded", async () => {
  vi.stubEnv("ATOMICUNIT_DRY_RUN", "1");
  const problems: string[] = [];
  const { shown } = await dry({ policy, dryRun: false, onDiagnostic: (d) => problems.push(d.code) });
  expect(shown[0]).toContain("POST https://www.atomicunit.io/api/v1/events");
  expect(problems).toEqual(["dry_run"]);
});

it("stays silent when switched off, and real sending isn't a dry run", async () => {
  vi.stubEnv("ATOMICUNIT_DRY_RUN", "0");
  vi.stubEnv("ATOMICUNIT_DISABLED", "1");
  const { a, shown } = await dry({ dryRun: true, policy });
  expect(shown).toEqual([]);
  expect(a.diagnostics()).toMatchObject({ enabled: false, dryRun: false });
  vi.unstubAllEnvs();
  expect(harness().sdk.diagnostics()).toMatchObject({ enabled: true, dryRun: false });
});

it("never breaks the app, even if printing fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => { throw new Error("closed"); });
  const a = createAtomicUnit({ dryRun: true, policy, silent: true });
  expect(() => work(a)).not.toThrow();
  await expect(a.flush()).resolves.toBeUndefined();
});

it("sends to AtomicUnit's own address when none is set", async () => {
  vi.stubEnv("ATOMICUNIT_ENDPOINT", "");
  const h = harness({ endpoint: undefined });
  work(h.sdk);
  await h.sdk.flush();
  expect(h.requests[0]!.url).toBe("https://www.atomicunit.io/api/v1/events");
});
