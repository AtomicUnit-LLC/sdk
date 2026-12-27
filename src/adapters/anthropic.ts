import { METRICS, type PricingConditions, type UsageQuantity } from "../schema.js";
import { batchEventId, batchesOf, keep } from "./batches.js";
import { count, isStream, mayHaveBeenBilled, platformOf, tapStream, wrapMethod } from "./observe.js";
import type { AdapterHost, ObservedUsage, WrapOptions } from "./types.js";
import { onCopies, optionsForCopy } from "./watching.js";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Refusals that arrive before any output are billed only in these categories (Anthropic docs, read 2026-12-13). */
const BILLED_REFUSALS = new Set(["bio", "frontier_llm", "reasoning_extraction"]);

/** Anthropic reports uncached input, cache reads and cache writes as separate, non-overlapping counts. */
export function anthropicTokens(u: Obj, withOutput = true): UsageQuantity[] {
  const split = obj(u.cache_creation);
  let w5m = count(split.ephemeral_5m_input_tokens);
  let w1h = count(split.ephemeral_1h_input_tokens);
  let unspecified = Math.max(0, count(u.cache_creation_input_tokens) - w5m - w1h);
  // A stream's final totals can exceed the split given at its start. Only one lifetime in use: the rest is that one.
  if (unspecified && w5m && !w1h) [w5m, unspecified] = [w5m + unspecified, 0];
  else if (unspecified && w1h && !w5m) [w1h, unspecified] = [w1h + unspecified, 0];
  const out: UsageQuantity[] = [{ metric: METRICS.inputUncached, quantity: count(u.input_tokens) }];
  const add = (metric: string, quantity: number) => quantity > 0 && out.push({ metric, quantity });
  add(METRICS.cacheRead, count(u.cache_read_input_tokens));
  add(METRICS.cacheWrite5m, w5m);
  add(METRICS.cacheWrite1h, w1h);
  add(METRICS.cacheWriteUnspecified, unspecified);
  if (withOutput) out.push({ metric: METRICS.output, quantity: count(u.output_tokens) });
  return out;
}

function serverTools(u: Obj): UsageQuantity[] {
  return Object.entries(obj(u.server_tool_use))
    .filter(([metric, n]) => /^[a-z][a-z0-9_]{0,63}$/.test(metric) && count(n) > 0)
    .map(([metric, n]) => ({ metric, quantity: count(n) }));
}

interface Message {
  model?: string;
  usage: Obj;
  stopReason?: string;
  refusalCategory?: string | null;
}

export function anthropicUsage(m: Message, requestedModel: string | undefined, operation: string, platform: PricingConditions["platform"]): ObservedUsage[] {
  const u = m.usage;
  const conditions: PricingConditions = { ...(platform ? { platform } : {}) };
  for (const key of ["service_tier", "speed", "inference_geo"] as const) {
    const v = str(u[key]);
    if (v) conditions[key] = v;
  }
  const model = m.model ?? requestedModel ?? "unknown";
  const base = { provider: "anthropic", operation, status: "complete" as const };
  const iterations = Array.isArray(u.iterations) ? u.iterations.map(obj) : [];

  // Compaction, advisor and fallback steps are billed separately, some at another model's price, and are NOT in the
  // top-level totals. When any is present, the per-step list is the record of what is billed.
  if (iterations.some((i) => i.type !== "message")) {
    const steps = iterations.map((i, n): ObservedUsage => {
      const declinedFirst = i.type === "message" && count(i.output_tokens) === 0 && iterations.slice(n + 1).some((x) => x.type === "fallback_message");
      return {
        ...base,
        modelId: str(i.model) ?? requestedModel ?? model,
        operation: i.type === "message" ? operation : `${operation}:${str(i.type) ?? "step"}`,
        usage: anthropicTokens(i),
        // Whether a decline before any output is billed depends on its category, which the step list doesn't give.
        conditions: declinedFirst ? { ...conditions, billed: "uncertain" } : conditions,
      };
    });
    const tools = serverTools(u);
    if (tools.length) steps.push({ ...base, modelId: model, operation: `${operation}:server_tools`, usage: tools, conditions });
    return steps;
  }

  if (m.stopReason === "refusal" && count(u.output_tokens) === 0) {
    conditions.billed = BILLED_REFUSALS.has(m.refusalCategory ?? "") ? "yes" : "no";
  }
  return [{ ...base, modelId: model, usage: [...anthropicTokens(u), ...serverTools(u)], conditions }];
}

function observeMessages(resource: unknown, operation: string, client: unknown, host: AdapterHost, opts: WrapOptions): boolean {
  return wrapMethod(resource, "create", host, (args) => {
    const params = obj(args[0]);
    const requested = str(params.model);
    const context = host.context();
    const at = new Date();
    const platform = opts.platform ?? platformOf(client, "api.anthropic.com");
    const emit = (all: ObservedUsage[]) => all.forEach((o) => host.emit(o, context, at));
    const unknown = (reason: string) =>
      emit([{ provider: "anthropic", modelId: requested ?? "unknown", operation, usage: [], status: "unknown", reason, conditions: { platform } }]);
    return {
      result(data) {
        if (isStream(data)) return observeStream(data, requested, operation, platform, emit, unknown);
        const m = obj(data);
        if (!m.usage) return unknown("no_usage_in_response");
        emit(anthropicUsage({ model: str(m.model), usage: obj(m.usage), stopReason: str(m.stop_reason), refusalCategory: str(obj(m.stop_details).category) }, requested, operation, platform));
      },
      error(err) {
        if (mayHaveBeenBilled(err)) unknown("cancelled_or_timed_out");
      },
      raw: () => unknown("raw_response"),
    };
  });
}

function observeStream(
  stream: object, requested: string | undefined, operation: string, platform: PricingConditions["platform"],
  emit: (all: ObservedUsage[]) => void, unknown: (reason: string) => void,
): void {
  const m: Message = { usage: {} };
  let started = false;
  let final = false;
  tapStream(
    stream,
    (event) => {
      const e = obj(event);
      if (e.type === "message_start") {
        const message = obj(e.message);
        started = true;
        m.model = str(message.model);
        m.usage = { ...obj(message.usage) };
      } else if (e.type === "message_delta") {
        // Totals are cumulative: the latest value replaces the earlier one.
        for (const [k, v] of Object.entries(obj(e.usage))) if (v !== null && v !== undefined) m.usage[k] = v;
        const delta = obj(e.delta);
        if (str(delta.stop_reason)) {
          final = true;
          m.stopReason = str(delta.stop_reason);
          m.refusalCategory = str(obj(delta.stop_details).category);
        }
      }
    },
    () => {
      if (final) return emit(anthropicUsage(m, requested, operation, platform));
      if (!started) return unknown("stream_interrupted");
      // The input was counted when the stream opened; how much output was billed is not known.
      const [known] = anthropicUsage({ model: m.model, usage: { ...m.usage, iterations: undefined } }, requested, operation, platform);
      if (known) emit([{ ...known, usage: anthropicTokens(m.usage, false), status: "partial", reason: "stream_interrupted" }]);
    },
  );
}

/** The only prompt length at which a Claude price changes. Requests on either side of it are added up apart. */
const LONG_PROMPT = 100_000;

/** Each result says what its request used. Only those that succeeded are charged. They are added up as the application reads them. */
function observeBatches(resource: unknown, operation: string, client: unknown, host: AdapterHost, opts: WrapOptions): void {
  const { startedBy, endedAt, recorded } = batchesOf(host);
  const nothing = () => {};
  wrapMethod(resource, "create", host, () => {
    const context = host.context();
    return { result: (b) => void (str(obj(b).id) && keep(startedBy, str(obj(b).id)!, context)), error: nothing, raw: nothing };
  });
  // results() asks for the batch first, so when it ended is always known by then.
  wrapMethod(resource, "retrieve", host, () => ({
    result(b) {
      const { id, ended_at } = obj(b);
      const at = new Date(str(ended_at) ?? NaN);
      if (str(id) && !Number.isNaN(at.getTime())) keep(endedAt, str(id)!, at);
    },
    error: nothing,
    raw: nothing,
  }));
  wrapMethod(resource, "results", host, (args) => {
    const id = str(args[0]);
    if (!id) return undefined;
    const context = startedBy.get(id) ?? host.context();
    const platform = opts.platform ?? platformOf(client, "api.anthropic.com");
    return {
      result(results) {
        if (!isStream(results)) return;
        const sums = new Map<string, { first: ObservedUsage; usage: Map<string, number>; requests: number }>();
        let missing = false;
        tapStream(results, (line) => {
          const r = obj(obj(line).result);
          if (r.type !== "succeeded") return;
          const m = obj(r.message);
          if (!m.usage) return void (missing = true);
          const message = { model: str(m.model), usage: { ...obj(m.usage), service_tier: "batch" }, stopReason: str(m.stop_reason), refusalCategory: str(obj(m.stop_details).category) };
          for (const o of anthropicUsage(message, undefined, operation, platform)) {
            const prompt = o.usage.reduce((n, u) => n + (/^input_.*_tokens$/.test(u.metric) ? u.quantity as number : 0), 0);
            const key = JSON.stringify([o.modelId, o.operation, Object.entries(o.conditions).sort(), prompt > LONG_PROMPT]);
            let sum = sums.get(key);
            if (!sum) sums.set(key, (sum = { first: o, usage: new Map(), requests: 0 }));
            sum.requests++;
            for (const u of o.usage) sum.usage.set(u.metric, (sum.usage.get(u.metric) ?? 0) + (u.quantity as number));
          }
        }, (_err, toTheEnd) => {
          if (recorded.has(id)) return;
          const at = endedAt.get(id) ?? new Date();
          const unknown = (reason: string, eventId: string) =>
            host.emit({ provider: "anthropic", modelId: "unknown", operation, usage: [], status: "unknown", reason, conditions: { platform }, eventId }, context, at);
          // A part would count again when the application reads the results once more, and in full.
          if (!toTheEnd) return unknown("stream_interrupted", `${batchEventId("anthropic", id)}.unread`);
          keep(recorded, id, true);
          if (missing) unknown("no_usage_in_response", `${batchEventId("anthropic", id)}.missing`);
          // Results come in any order, and must get the same ids each time.
          [...sums].sort(([a], [b]) => (a < b ? -1 : 1)).forEach(([, { first, usage, requests }], n) => host.emit({
            ...first,
            usage: [...usage].map(([metric, quantity]) => ({ metric, quantity })),
            conditions: { ...first.conditions, ...(requests > 1 ? { requests } : {}) },
            eventId: batchEventId("anthropic", id, n),
          }, context, at));
        });
      },
      error: nothing,
      raw: nothing,
    };
  });
}

export function instrumentAnthropic(client: unknown, host: AdapterHost, opts: WrapOptions): boolean {
  const c = obj(client);
  const messages = obj(c.messages);
  const beta = obj(obj(c.beta).messages);
  const ok = observeMessages(c.messages, "messages.create", client, host, opts);
  observeMessages(obj(c.beta).messages, "beta.messages.create", client, host, opts);
  observeBatches(messages.batches, "messages.batches", client, host, opts);
  observeBatches(beta.batches, "beta.messages.batches", client, host, opts);
  onCopies(client, host, (copy) => instrumentAnthropic(copy, host, optionsForCopy(client, copy, opts)));
  return ok;
}
