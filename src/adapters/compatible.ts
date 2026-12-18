import { METRICS } from "../schema.js";
import { count } from "./observe.js";
import type { AdapterHost } from "./types.js";
import { gap, metric, obj, observe, str, type Obj, type Used } from "./watching.js";

/**
 * Providers that answer in OpenAI's shape. Their own client works, and so does the `openai` package pointed at their
 * address. Some also say what the call cost; that is then recorded instead of the tokens.
 */

const first = (...v: unknown[]): number => count(v.find((x) => x !== undefined && x !== null));

/**
 * With the owner's own key at the model's provider, OpenRouter's figure is only its fee. Not every answer says whose key
 * it was; then a figure far below what the model's provider charged can't be the whole cost.
 */
function onlyFee(u: Obj): boolean {
  const own = u.is_byok ?? u.isByok;
  if (typeof own === "boolean") return own;
  const upstream = first(obj(u.cost_details).upstream_inference_cost, obj(u.costDetails).upstreamInferenceCost);
  return count(u.cost) < upstream / 2;
}

/** What the provider charged for one call, in US dollars. Undefined if it doesn't say, or didn't charge for it itself. */
export function chargedUSD(provider: string, u: Obj): number | undefined {
  const cost = provider === "xai" ? count(u.cost_in_usd_ticks) / 1e10
    : provider === "perplexity" ? first(obj(u.cost).total_cost)
      : provider === "openrouter" && !onlyFee(u) ? count(u.cost) : 0;
  return cost > 0 ? cost : undefined;
}

/** Cached tokens are part of the input. Reasoning is part of the output, except where the total says it comes on top. */
export function tokens(u: Obj): Used {
  const inDetails = obj(u.prompt_tokens_details ?? u.input_tokens_details ?? u.promptTokensDetails ?? u.inputTokensDetails);
  const outDetails = obj(u.completion_tokens_details ?? u.output_tokens_details ?? u.completionTokensDetails ?? u.outputTokensDetails);
  const input = first(u.prompt_tokens, u.input_tokens, u.promptTokens, u.inputTokens);
  const output = first(u.completion_tokens, u.output_tokens, u.completionTokens, u.outputTokens);
  const cached = first(inDetails.cached_tokens, inDetails.cachedTokens, u.prompt_cache_hit_tokens, u.cached_tokens);
  const writes = first(inDetails.cache_write_tokens, inDetails.cacheWriteTokens);
  const reasoning = first(outDetails.reasoning_tokens, outDetails.reasoningTokens);
  const onTop = reasoning > 0 && first(u.total_tokens, u.totalTokens) === input + output + reasoning;
  const uncached = input - cached - writes;
  return {
    usage: input + output === 0 ? [] : [
      { metric: METRICS.inputUncached, quantity: Math.max(0, uncached) }, ...metric(METRICS.cacheRead, cached), ...metric(METRICS.cacheWriteUnspecified, writes),
      { metric: METRICS.output, quantity: output + (onTop ? reasoning : 0) },
    ],
    ...(uncached < 0 ? { missing: "inconsistent_usage" } : {}),
  };
}

export type Compatible = "openrouter" | "together" | "fireworks" | "deepseek" | "xai" | "perplexity" | "cerebras";

export function compatible(provider: Compatible, client: Obj, host: AdapterHost): boolean {
  const read = (r: Obj): Used => {
    const base = { modelId: str(r.model), tier: str(r.service_tier ?? r.serviceTier) };
    if (!r.usage) return { ...base, missing: "no_usage_in_response" };
    const cost = chargedUSD(provider, obj(r.usage));
    return cost === undefined ? { ...base, ...tokens(obj(r.usage)) } : { ...base, cost };
  };
  const event = (e: Obj, seen: Obj): boolean => {
    const d = obj(e.response ?? e);
    for (const k of ["model", "service_tier", "serviceTier"]) if (str(d[k])) seen[k] = d[k];
    if (d.usage) seen.usage = d.usage;
    if (str(e.type)?.startsWith("response.")) return /^response\.(completed|incomplete|failed)$/.test(str(e.type)!) && !!d.usage;
    // Some count along in every chunk, so a total is only final with or after the last word.
    const choices = Array.isArray(e.choices) ? e.choices.map(obj) : [];
    if (!choices.length || choices.some((c) => c.finish_reason || c.finishReason)) seen.done = true;
    return !!seen.done && !!seen.usage;
  };
  const watch = (resource: unknown, method: string, operation: string, model: (a: unknown[]) => Obj = (a) => obj(a[0])) =>
    observe(resource, method, host, (a) => {
      const params = model(a);
      const asked = obj(params.stream_options ?? params.streamOptions);
      return {
        provider, operation, modelId: str(params.model), read, event,
        ...(params.stream === true && operation.startsWith("chat") && asked.include_usage !== true && asked.includeUsage !== true ? { withoutTotals: "include_usage_not_set" } : {}),
      };
    });

  const { responses, images } = client;
  let ok = watch(obj(client.chat).completions, "create", "chat.completions.create");
  if (provider === "openrouter") {
    // OpenRouter's own client has other names for the same calls.
    ok = watch(client.chat, "send", "chat.send", (a) => obj(obj(a[0]).chatRequest ?? a[0])) || ok;
    watch(responses, "send", "responses.send", (a) => obj(obj(a[0]).responsesRequest ?? a[0]));
    watch(client.embeddings, "generate", "embeddings.generate", (a) => obj(obj(a[0]).requestBody ?? a[0]));
  }
  if (provider === "perplexity") {
    observe(client.search, "create", host, () => ({ provider, operation: "search.create", modelId: "search", read: () => ({ usage: [{ metric: "api_requests", quantity: 1 }] }) }));
  }
  ok = watch(responses, "create", "responses.create") || ok;
  watch(client.completions, "create", "completions.create");
  watch(client.embeddings, "create", "embeddings.create");
  watch(client.rerank, "create", "rerank.create");
  const audio = obj(client.audio);
  const unseen: [unknown, string, string][] = [
    [images, "generate", "images.generate"], [images, "edit", "images.edit"], [client.videos, "create", "videos.create"], [client.batches, "create", "batches.create"],
    [audio.speech, "create", "audio.speech.create"], [audio.transcriptions, "create", "audio.transcriptions.create"], [audio.translations, "create", "audio.translations.create"],
  ];
  for (const [resource, method, operation] of unseen) observe(resource, method, host, (a) => gap(provider, operation, str(obj(a[0]).model)));
  return ok;
}
