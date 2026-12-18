import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AtomicUnitEvent } from "../src/schema.js";
import { accepts } from "./rules.js";
import { harness } from "./support.js";

const TYPES = ["activity", "cost", "driver", "name", "revenue", "usage"];
const examples = JSON.parse(readFileSync(new URL("../docs/event-examples.json", import.meta.url), "utf8")) as AtomicUnitEvent[];
const types = (events: AtomicUnitEvent[]) => [...new Set(events.map((e) => e.event_type))].sort();

describe("the event format", () => {
  // Released versions send these. If one fails, the rules broke apps that are already deployed: change the rules, not the example.
  it.each(examples.map((e) => [e.event_id, e] as const))("still accepts the published example %s", (_, e) => expect(accepts(e)).toEqual([]));

  it("has an example of every type", () => expect(types(examples)).toEqual(TYPES));

  it("refuses a field that isn't listed, in every type", () => {
    for (const e of examples) expect(accepts({ ...e, prompt: "text" }), e.event_type).not.toEqual([]);
  });

  it("accepts every type of event as the SDK sends it", async () => {
    const h = harness({ featureNames: { insights: "Insights" } });
    h.sdk.withActivity({ accountId: "firm_104", accountName: "Acme", userId: null, featureId: "insights", activityId: "generate_insight" }, () => {
      h.sdk.recordUsage({ provider: "example", modelId: "search", usage: [{ metric: "searches", quantity: 1 }] });
      h.sdk.recordCost({ provider: "example", amount: "0.005", currency: "USD", sourceId: "charge_1" });
      h.sdk.recordDriver({ metric: "compute_seconds", quantity: 12.5 });
      h.sdk.recordRevenue({ kind: "payment", amount: "49.00", currency: "USD", sourceId: "pay_1" });
    });
    await h.sdk.flush();
    expect(h.problems).toEqual([]);
    const sent = [...h.events, ...h.names];
    expect(types(sent)).toEqual(TYPES);
    for (const e of sent) expect(accepts(e), JSON.stringify(e)).toEqual([]);
  });
});
