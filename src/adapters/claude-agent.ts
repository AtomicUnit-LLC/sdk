import type { Attribution } from "../context.js";
import type { PricingConditions, UsageQuantity } from "../schema.js";
import { anthropicTokens } from "./anthropic.js";
import { keep } from "./batches.js";
import { count, isEager, isStream, tapStream, watch } from "./observe.js";
import type { AdapterHost, ObservedUsage, WrapOptions } from "./types.js";
import { metric, obj, onCall, str, type Obj } from "./watching.js";

/**
 * The Claude Agent SDK. It runs Claude Code as a program of its own, which makes the calls, so no client in this process
 * sees them. What they used is in the messages the application reads: a `result` ends each turn, with totals by model
 * that include subagents. Checked with version 0.3.358 and the real program against an imitation of Anthropic's API.
 *
 * Those totals grow through a session, and a resumed session begins with what it used before. So a turn is what a total
 * has grown by, and only what this process can prove belongs to the turn is recorded.
 */

type Totals = Map<string, Obj>;
const COUNTS = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens", "cacheCreationEphemeral5mInputTokens", "cacheCreationEphemeral1hInputTokens", "webSearchRequests"];

/** The last totals of each session, for the AtomicUnit client: an app calls query() again to go on with one. */
const all = new WeakMap<AdapterHost, Map<string, Totals>>();
function sessionsOf(host: AdapterHost): Map<string, Totals> {
  let s = all.get(host);
  if (!s) all.set(host, (s = new Map()));
  return s;
}

/** Totals in the shape Anthropic's own answers have. */
const asAnthropic = (t: Obj): Obj => ({
  input_tokens: t.inputTokens, output_tokens: t.outputTokens, cache_read_input_tokens: t.cacheReadInputTokens, cache_creation_input_tokens: t.cacheCreationInputTokens,
  cache_creation: { ephemeral_5m_input_tokens: t.cacheCreationEphemeral5mInputTokens, ephemeral_1h_input_tokens: t.cacheCreationEphemeral1hInputTokens },
});
const inputOf = (u: Obj): number => count(u.input_tokens) + count(u.cache_read_input_tokens) + count(u.cache_creation_input_tokens);
/** "claude-sonnet-5-6[1m]" is Claude Code's own way to ask for a long context. */
const plain = (model: string): string => model.replace(/\[[^\]]*\]$/, "");

/** How much each total has grown. Undefined if one is smaller: then they began again, or belong to another session. */
function growth(now: Totals, before: Totals): Totals | undefined {
  for (const [model, was] of before) for (const c of COUNTS) if (count(now.get(model)?.[c]) < count(was[c])) return undefined;
  const out: Totals = new Map();
  for (const [model, t] of now) out.set(model, { ...t, ...Object.fromEntries(COUNTS.map((c) => [c, count(t[c]) - count(before.get(model)?.[c])])) });
  return out;
}

/** List prices are Anthropic's own, for calls paid with a key. A subscription or a cloud is billed in another way. */
function platformFor(options: Obj, provider: unknown, key: string | undefined, given: WrapOptions): NonNullable<PricingConditions["platform"]> {
  if (given.platform) return given.platform;
  // `env` replaces the program's whole environment.
  const address = str((options.env ? obj(options.env) : process.env).ANTHROPIC_BASE_URL);
  let own = true;
  try {
    own = !address || new URL(address).host === "api.anthropic.com";
  } catch {
    own = false;
  }
  return own && provider === "firstParty" && key !== undefined && key !== "none" && key !== "oauth" ? "first_party" : "other";
}

function observeQuery(query: AsyncIterable<unknown>, options: Obj, host: AdapterHost, given: WrapOptions, context: Attribution): void {
  const sessions = sessionsOf(host);
  const resumed = options.resume !== undefined || options.continue === true;
  let before: Totals | undefined = resumed ? sessions.get(str(options.resume) ?? "") : new Map();
  let first = true;
  let key: string | undefined;
  let working = false;
  let at = new Date();
  /** Messages of the turn so far, by id: one message arrives in several parts. Their output isn't final. */
  let seen = new Map<string, { model: string; usage: Obj; main: boolean }>();

  const emit = (modelId: string, usage: UsageQuantity[], platform: ObservedUsage["conditions"]["platform"], more: Partial<ObservedUsage> = {}, conditions: PricingConditions = {}) =>
    host.emit({ provider: "anthropic", modelId, operation: "agent.query", usage, status: "complete", ...more, conditions: { platform, ...conditions } }, context, at);
  const requestsOf = (model: string) => [...seen.values()].filter((m) => m.model === model).length;
  /** What the main conversation's calls had in common, such as fast mode, which has prices of its own. */
  const shared = (usage: Obj): PricingConditions => Object.fromEntries(["service_tier", "speed", "inference_geo"].flatMap((k) => (str(usage[k]) ? [[k, usage[k]]] : [])));

  const turnOver = () => {
    seen = new Map();
    working = false;
  };

  const result = (r: Obj) => {
    const totals: Totals = new Map(Object.entries(obj(r.modelUsage)).map(([m, t]) => [m, obj(t)]));
    const session = str(r.session_id);
    const main = obj(r.usage);
    const mainModels = new Set([...seen.values()].filter((m) => m.main).map((m) => m.model));
    const nameOf = (model: string, t: Obj) => plain(str(t.canonicalModel) ?? model);

    if (first && resumed && before === undefined && session) before = sessions.get(session);
    let turn = before && growth(totals, before);
    if (first && resumed) {
      // Another process may have gone on with the session since. It is this turn alone if the calls seen in it account
      // for all the input the totals have grown by.
      const known = new Map<string, number>();
      for (const m of seen.values()) known.set(m.model, (known.get(m.model) ?? 0) + inputOf(m.usage));
      const proven = turn && [...turn].every(([m, t]) => inputOf(asAnthropic(t)) === (known.get(plain(m)) ?? known.get(nameOf(m, t)) ?? 0));
      if (!proven) turn = undefined;
    } else if (!turn) turn = totals; // /clear starts the totals again.

    if (turn) {
      for (const [model, t] of turn) {
        const usage = [...anthropicTokens(asAnthropic(t)), ...metric("web_search_requests", t.webSearchRequests)];
        if (!usage.some((u) => count(u.quantity) > 0)) continue;
        const requests = Math.max(requestsOf(plain(model)), requestsOf(nameOf(model, t)));
        const isMain = mainModels.has(plain(model)) || mainModels.has(nameOf(model, t));
        emit(nameOf(model, t), usage, platformFor(options, t.provider, key, given), {}, { ...(isMain ? shared(main) : {}), ...(requests > 1 ? { requests } : {}) });
      }
    } else if (inputOf(main) + count(main.output_tokens) > 0) {
      // The main conversation's own numbers are always of this turn. Those of subagents and helpers aren't known.
      const [model] = mainModels;
      const t = [...totals].find(([m, x]) => plain(m) === model || nameOf(m, x) === model)?.[1];
      const requests = [...seen.values()].filter((m) => m.main).length;
      emit(mainModels.size === 1 ? model! : "unknown", [...anthropicTokens(main), ...metric("web_search_requests", obj(main.server_tool_use).web_search_requests)], platformFor(options, t?.provider, key, given),
        { status: "partial", reason: "resumed_session" }, { ...shared(main), ...(requests > 1 ? { requests } : {}) });
    }
    before = totals;
    first = false;
    if (session) keep(sessions, session, totals);
    turnOver();
  };

  /** Reading stopped in the middle of a turn. The input of the calls seen is known, their output isn't. */
  const stopped = () => {
    if (!working) return;
    const sums = new Map<string, { usage: Map<string, number>; requests: number }>();
    for (const m of seen.values()) {
      if (!inputOf(m.usage)) continue;
      let sum = sums.get(m.model);
      if (!sum) sums.set(m.model, (sum = { usage: new Map(), requests: 0 }));
      sum.requests++;
      for (const u of anthropicTokens(m.usage, false)) sum.usage.set(u.metric, (sum.usage.get(u.metric) ?? 0) + count(u.quantity));
    }
    // Which service answered is only said at the end, so without a key of Anthropic's it stays open.
    for (const [model, { usage, requests }] of sums) {
      emit(model, [...usage].map(([name, quantity]) => ({ metric: name, quantity })), platformFor(options, "firstParty", key, given), { status: "partial", reason: "stream_interrupted" }, requests > 1 ? { requests } : {});
    }
    if (!sums.size && !seen.size) emit("unknown", [], platformFor(options, "firstParty", key, given), { status: "unknown", reason: "stream_interrupted" });
    turnOver();
  };

  tapStream(sourceOf(query), (message) => {
    const m = obj(message);
    if (m.type === "system" && m.subtype === "init") {
      key = str(m.apiKeySource) ?? key;
      if (!working) at = new Date();
      working = true;
    } else if (m.type === "assistant") {
      const answer = obj(m.message);
      const [id, model] = [str(answer.id), str(answer.model)];
      working = true;
      // "<synthetic>": Claude Code's own words, such as that nobody is signed in.
      if (id && model && !seen.has(id)) seen.set(id, { model: plain(model), usage: model.startsWith("<") ? {} : obj(answer.usage), main: !m.parent_tool_use_id && !model.startsWith("<") });
    } else if (m.type === "result") result(m);
  }, stopped);
  // Closed by the application, the rest is never read.
  onCall(query, "close", host, stopped);
}

/** `for await` on a query reads one generator inside it, and so does its own next(). That is the one place to watch. */
function sourceOf(query: AsyncIterable<unknown>): object {
  const inner = query[Symbol.asyncIterator]();
  return inner === query[Symbol.asyncIterator]() && typeof inner.next === "function" ? inner : query;
}

const STANDINS = new WeakMap<object, { host: AdapterHost; standin: object }>();

/** `query`, or `startup`, which gives an object with a `query` of its own. Both are plain functions, so what is given back is a stand-in. */
export function instrumentClaudeAgent<T extends object>(given: T, host: AdapterHost, opts: WrapOptions): T | undefined {
  if (typeof given !== "function") return undefined;
  const known = STANDINS.get(given);
  if (known) {
    if (known.host !== host) host.alreadyWrapped();
    return known.standin as T;
  }
  const standin = new Proxy(given, {
    apply(target, self, args: unknown[]) {
      const returned: unknown = Reflect.apply(target as unknown as (...a: unknown[]) => unknown, self, args);
      try {
        const options = obj(obj(args[0]).options);
        if (isStream(returned)) observeQuery(returned, options, host, opts, host.context());
        else if (isEager(returned)) {
          return watch(returned, (warm) => {
            if (!onCall(warm, "query", host, (q) => void (isStream(q) && observeQuery(q, options, host, opts, host.context())))) host.notFollowed("startup");
          }, () => {}, () => {});
        } else host.notFollowed("query");
      } catch {
        // Observation must never affect the application.
      }
      return returned;
    },
  });
  for (const k of [given, standin]) STANDINS.set(k, { host, standin });
  return standin;
}
