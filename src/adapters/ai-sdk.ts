import { AsyncLocalStorage } from "node:async_hooks";
import { METRICS, PROVIDER_PATTERN, WORD_PATTERN, type PricingConditions, type UsageQuantity } from "../schema.js";
import { anthropicUsage } from "./anthropic.js";
import { chargedUSD } from "./compatible.js";
import { count, mayHaveBeenBilled, wrapMethod } from "./observe.js";
import { openaiTokens } from "./openai.js";
import { geminiUsage } from "./services.js";
import type { AdapterHost, ObservedUsage, WrapOptions } from "./types.js";
import { arr, lastPart, metric, obj, str, type Obj } from "./watching.js";

/**
 * The Vercel AI SDK (ai 5 to 7). It calls providers with its own code, so a provider's official client never sees the
 * call. Everything it does with a model (generateText, streamText, agents, embed) goes through a few methods of the
 * model object, once for each request, retries included. Those are watched; what they return is given on as it is.
 */

/** Names the AI SDK gives providers, where AtomicUnit has another. */
const IDS: Record<string, string> = { togetherai: "together", gateway: "vercel-ai-gateway", azure: "openai", "azure-openai": "openai", "fal-ai": "fal", bedrock: "aws-bedrock", "amazon-bedrock": "aws-bedrock" };

/** "openai.responses" is openai; "google.vertex.chat" is google-vertex; Claude in any cloud is anthropic, as with Anthropic's own packages. */
function providerOf(name: string): string {
  const parts = name.toLowerCase().split(".");
  if (parts.includes("anthropic")) return "anthropic";
  if (parts.includes("vertex")) return "google-vertex";
  const id = IDS[parts[0]!] ?? parts[0]!;
  return PROVIDER_PATTERN.test(id) ? id : "unknown";
}

/** List prices are for the provider's own address only. */
function firstParty(provider: string, model: Obj): boolean {
  const config = obj(model.config);
  try {
    const url = typeof config.baseURL === "string" ? config.baseURL : typeof config.url === "function" ? String(config.url({ path: "/", modelId: str(model.modelId) })) : "";
    return new URL(url).host === `api.${provider}.com`;
  } catch {
    return false;
  }
}

/** Tools the provider charges for by the call. Told by what they return, because the app chooses their names. */
function toolCalls(results: Obj[], tools: Obj[]): UsageQuantity[] {
  const preview = tools.some((t) => str(t.id)?.startsWith("openai.web_search_preview"));
  const n = { search: 0, files: 0, code: 0 };
  for (const r of results.map((x) => obj(x.result ?? x.output))) {
    if (obj(r.action).type === "search") n.search++;
    else if (Array.isArray(r.queries)) n.files++;
    else if (Array.isArray(r.outputs)) n.code++;
  }
  return [...metric(preview ? "web_search_preview_requests" : "web_search_requests", n.search), ...metric("file_search_requests", n.files), ...metric("code_interpreter_calls", n.code)];
}

interface Seen {
  usage: Obj;
  metadata: Obj;
  modelId?: string | undefined;
  finish?: string | undefined;
  results: Obj[];
}

/** Tokens as the AI SDK counts them. Version 5 has plain numbers, later ones a group for input and output. */
function plainTokens(u: Obj, provider: string, metadata: Obj): { usage: UsageQuantity[]; missing?: string } {
  const grouped = typeof u.inputTokens === "object" && u.inputTokens !== null;
  const [i, o] = [obj(u.inputTokens), obj(u.outputTokens)];
  const cached = count(grouped ? i.cacheRead : u.cachedInputTokens);
  const writes = count(grouped ? i.cacheWrite : obj(obj(metadata.bedrock).usage).cacheWriteInputTokens);
  // Amazon counts cached tokens apart from the input, and version 5 passes that on.
  const uncached = grouped ? (typeof i.noCache === "number" ? i.noCache : count(i.total) - cached - writes) : provider === "aws-bedrock" ? count(u.inputTokens) : count(u.inputTokens) - cached;
  const output = count(grouped ? o.total : u.outputTokens);
  if (uncached + cached + writes + output === 0) return { usage: [] };
  return {
    usage: [{ metric: METRICS.inputUncached, quantity: Math.max(0, uncached) }, ...metric(METRICS.cacheRead, cached), ...metric(METRICS.cacheWriteUnspecified, writes), { metric: METRICS.output, quantity: output }],
    ...(uncached < 0 ? { missing: "inconsistent_usage" } : {}),
  };
}

/** What the call cost, where the metadata says so. */
function costOf(provider: string, seen: Seen): number | undefined {
  const raw = obj(seen.usage.raw);
  if (provider === "vercel-ai-gateway") {
    const g = obj(seen.metadata.gateway);
    // With the owner's own key at the provider, the gateway charges a fee at most; the provider's bill isn't known here.
    const ownKey = arr(obj(g.routing).attempts).some((a) => a.success === true && a.credentialType === "byok");
    const [cost, market] = [count(Number(g.cost)), count(Number(g.marketCost))];
    return cost > 0 && !ownKey && cost >= market / 2 ? cost : undefined;
  }
  if (provider === "openrouter") {
    const u = { ...obj(obj(seen.metadata.openrouter).usage), ...raw };
    return chargedUSD(provider, u);
  }
  if (provider === "xai") return chargedUSD(provider, { cost_in_usd_ticks: obj(seen.metadata.xai).costInUsdTicks ?? raw.cost_in_usd_ticks });
  if (provider === "perplexity") {
    const cost = obj(obj(seen.metadata.perplexity).cost);
    return (cost.currency ?? "USD") === "USD" ? chargedUSD(provider, { cost: { total_cost: cost.totalCost ?? obj(raw.cost).total_cost } }) : undefined;
  }
  return undefined;
}

type Draft = Omit<ObservedUsage, "operation">;

function languageUsage(provider: string, requested: string, platform: PricingConditions["platform"], seen: Seen, tools: Obj[]): Draft[] {
  const { usage: u, metadata } = seen;
  const raw = obj(u.raw);
  const modelId = seen.modelId ?? requested;
  const conditions: PricingConditions = platform ? { platform } : {};
  const draft = (usage: UsageQuantity[], missing?: string, id = modelId): Draft => ({
    provider, modelId: id, usage, status: !usage.length ? "unknown" : missing ? "partial" : "complete", ...(!usage.length || missing ? { reason: missing ?? "no_usage_in_response" } : {}), conditions,
  });

  if (provider === "anthropic") {
    const own = obj(Object.values(metadata).map(obj).find((m) => obj(m.usage).input_tokens !== undefined)?.usage ?? (raw.input_tokens !== undefined ? raw : undefined));
    // Version 5 only has the AI SDK's own word for it.
    const stop = seen.finish === "content-filter" ? "refusal" : seen.finish;
    if (own.input_tokens !== undefined) return anthropicUsage({ model: modelId, usage: own, ...(stop ? { stopReason: stop } : {}), refusalCategory: str(obj(obj(metadata.anthropic).stopDetails).category) }, requested, "", platform);
  }
  if (provider === "google" || provider === "google-vertex") {
    const own = Object.values(metadata).map(obj).find((m) => m.usageMetadata);
    const usageMetadata = own?.usageMetadata ?? (raw.promptTokenCount !== undefined ? raw : undefined);
    if (usageMetadata) {
      const g = geminiUsage({ usageMetadata, modelVersion: modelId, candidates: [{ groundingMetadata: own?.groundingMetadata }] });
      if (g.tier && WORD_PATTERN.test(g.tier)) conditions.service_tier = g.tier;
      return [draft(g.usage ?? [], g.missing)];
    }
  }
  if (provider === "openai") {
    const tier = str(obj(metadata.openai ?? metadata.azure).serviceTier);
    if (tier && WORD_PATTERN.test(tier)) conditions.service_tier = tier;
    const chat = raw.prompt_tokens !== undefined;
    const [input, output] = chat ? [raw.prompt_tokens, raw.completion_tokens] : [raw.input_tokens, raw.output_tokens];
    if (input !== undefined) {
      const t = openaiTokens(count(input), obj(chat ? raw.prompt_tokens_details : raw.input_tokens_details), count(output), obj(chat ? raw.completion_tokens_details : raw.output_tokens_details));
      return [draft([...t.usage, ...toolCalls(seen.results, tools)], t.consistent ? undefined : "inconsistent_usage")];
    }
  }
  const t = plainTokens(u, provider, metadata);
  return [draft(t.usage.length ? [...t.usage, ...(provider === "openai" ? toolCalls(seen.results, tools) : [])] : [], t.missing)];
}

/** Sees each part as it is read, and how reading ends. The application's reading decides the pace, as before. */
function tapReadable(stream: ReadableStream<unknown>, onPart: (part: Obj) => void, end: (err?: unknown) => void): ReadableStream<unknown> {
  const reader = stream.getReader();
  const quiet = (fn: () => void) => {
    try {
      fn();
    } catch {
      // Observation must never affect the call.
    }
  };
  return new ReadableStream<unknown>({
    async pull(controller) {
      try {
        const r = await reader.read();
        if (r.done) {
          quiet(() => end());
          controller.close();
          return;
        }
        quiet(() => onPart(obj(r.value)));
        controller.enqueue(r.value);
      } catch (err) {
        quiet(() => end(err));
        controller.error(err);
      }
    },
    cancel(reason) {
      quiet(() => end());
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

/** A wrapped model inside another wrapped one, such as through wrapLanguageModel: only the inner one is counted. */
const outer = new AsyncLocalStorage<{ counted: boolean }>();
const WATCHED = new WeakSet<object>();

function instrumentModel(model: Obj, host: AdapterHost, opts: WrapOptions): boolean {
  const language = typeof model.doStream === "function";
  let ok = false;
  for (const method of ["doGenerate", "doStream", "doEmbed", "doRerank"]) {
    const original = model[method];
    if (typeof original !== "function") continue;
    if (WATCHED.has(original)) {
      ok = wrapMethod(model, method, host, () => undefined);
      continue;
    }
    let scope = { counted: false };
    Object.defineProperty(model, method, {
      configurable: true, writable: true, enumerable: false,
      value: function (this: unknown, ...args: unknown[]): unknown {
        const mine = { counted: false };
        const returned: unknown = outer.run(mine, () => Reflect.apply(original, this, args));
        // Read by the watcher below as soon as this returns, before anything else can run.
        scope = mine;
        return returned;
      },
    });
    ok = wrapMethod(model, method, host, (args) => {
      const mine = scope;
      const around = outer.getStore();
      if (around) around.counted = true;
      const options = obj(args[0]);
      const context = host.context();
      const at = new Date();
      const provider = providerOf(str(model.provider) ?? "unknown");
      const requested = (provider.startsWith("google") || provider === "aws-bedrock" ? lastPart(str(model.modelId)) : str(model.modelId)) ?? "unknown";
      const platform = provider === "anthropic" || provider === "openai" ? (opts.platform ?? (firstParty(provider, model) ? "first_party" : "other")) : undefined;
      const operation = `ai_sdk.${method === "doGenerate" ? (language ? "generate" : "media") : method === "doStream" ? "stream" : method === "doEmbed" ? "embed" : "rerank"}`;
      let reported = false;
      const emit = (drafts: Draft[]) => {
        if (reported || mine.counted) return;
        reported = true;
        for (const d of drafts) host.emit({ ...d, operation }, context, at);
      };
      const unknown = (reason: string, modelId = requested) => emit([{ provider, modelId, usage: [], status: "unknown", reason, conditions: platform ? { platform } : {} }]);
      const report = (seen: Seen) => {
        const amount = costOf(provider, seen);
        if (amount !== undefined) {
          if (!reported && !mine.counted) host.cost({ provider, modelId: seen.modelId ?? requested, amount }, context, at);
          reported = true;
        } else if (language) emit(languageUsage(provider, requested, platform, seen, arr(options.tools)));
        else if (method === "doEmbed" && count(seen.usage.tokens) > 0) emit([{ provider, modelId: requested, usage: metric(METRICS.inputUncached, seen.usage.tokens), status: "complete", conditions: platform ? { platform } : {} }]);
        else unknown(method === "doEmbed" ? "no_usage_in_response" : "unsupported_endpoint");
      };
      const modelOf = (r: Obj) => {
        const id = str(r.modelId);
        return provider.startsWith("google") || provider === "aws-bedrock" ? lastPart(id) : id;
      };
      return {
        result(data) {
          const r = obj(data);
          const finish = (f: unknown) => str(f) ?? str(obj(f).raw);
          if (method !== "doStream") {
            return report({ usage: obj(r.usage), metadata: obj(r.providerMetadata), modelId: modelOf(obj(r.response)), finish: finish(r.finishReason), results: arr(r.content).filter((c) => c.type === "tool-result") });
          }
          if (!(r.stream instanceof ReadableStream)) return unknown("no_usage_in_response");
          const seen: Seen = { usage: {}, metadata: {}, results: [] };
          // Stopped by the application, the stream can simply be left unread.
          const signal = options.abortSignal instanceof AbortSignal ? options.abortSignal : undefined;
          const stopped = () => {
            signal?.removeEventListener("abort", stopped);
            unknown("stream_interrupted", seen.modelId);
          };
          signal?.addEventListener("abort", stopped);
          r.stream = tapReadable(r.stream, (part) => {
            if (part.type === "response-metadata") seen.modelId = modelOf(part) ?? seen.modelId;
            else if (part.type === "tool-result") seen.results.push({ result: part.result });
            else if (part.type === "finish") {
              Object.assign(seen, { usage: obj(part.usage), metadata: obj(part.providerMetadata), finish: finish(part.finishReason) });
              report(seen);
            }
          }, stopped);
        },
        error(err) {
          if (mayHaveBeenBilled(err)) unknown("cancelled_or_timed_out");
        },
        raw: () => {},
      };
    });
    WATCHED.add(model[method] as object);
  }
  return ok;
}

const isModel = (v: unknown): v is Obj => !!v && typeof v === "object" && ["doGenerate", "doStream", "doEmbed", "doRerank"].some((m) => typeof (v as Obj)[m] === "function");
/** Providers are functions with more functions on them, so what is given back is a stand-in that watches the models they make. */
const STANDINS = new WeakMap<object, { host: AdapterHost; standin: object }>();

export function instrumentAISDK<T extends object>(given: T, host: AdapterHost, opts: WrapOptions): T | undefined {
  if (isModel(given)) return instrumentModel(given, host, opts) ? given : undefined;
  const source = given as unknown as Obj;
  if (!["languageModel", "embeddingModel", "textEmbeddingModel", "imageModel"].some((m) => typeof source[m] === "function")) return undefined;
  const known = STANDINS.get(given);
  if (known) {
    if (known.host !== host) host.alreadyWrapped();
    return known.standin as T;
  }
  const seen = (value: unknown): unknown => {
    try {
      if (isModel(value)) instrumentModel(value, host, opts);
    } catch {
      // A model that can't be watched still works.
    }
    return value;
  };
  const methods = new WeakMap<object, unknown>();
  const standin = new Proxy(given, {
    apply: (target, self, args) => seen(Reflect.apply(target as unknown as (...a: unknown[]) => unknown, self, args)),
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      const fixed = Reflect.getOwnPropertyDescriptor(target, key);
      if (typeof value !== "function" || typeof key !== "string" || key === "constructor" || (fixed && !fixed.configurable && !fixed.writable)) return value;
      if (!methods.has(value)) {
        // Called on the provider itself, so classes with private fields work.
        methods.set(value, new Proxy(value, { apply: (fn, self, args) => seen(Reflect.apply(fn as (...a: unknown[]) => unknown, self === standin ? target : self, args)) }));
      }
      return methods.get(value);
    },
  });
  for (const key of [given, standin]) STANDINS.set(key, { host, standin });
  return standin;
}
