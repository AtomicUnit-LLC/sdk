import { anthropicUsage } from "./adapters/anthropic.js";
import { chargedUSD, tokens } from "./adapters/compatible.js";
import { openaiTokens } from "./adapters/openai.js";
import { bedrockUsage, geminiUsage } from "./adapters/services.js";
import { count } from "./adapters/observe.js";
import { lastPart, metric, obj, str, type Obj } from "./adapters/watching.js";
import { METRICS, type PricingConditions, type UsageQuantity } from "./schema.js";

/**
 * Reads a provider's usage object on its own, without the answer around it. For usage that didn't come
 * through a wrapped client, so that it is counted the same way. Only known counts are read; anything else in the object is ignored.
 */
export interface ReadUsage {
  modelId: string;
  /** What the provider says the call cost, in US dollars. Then there is no usage. */
  cost?: number;
  usage: UsageQuantity[];
  /** Why the usage isn't complete. Without any usage the amount is unknown. */
  missing?: string;
  conditions: PricingConditions;
}

/** Clouds put the owner's account or project in front of the model's name. */
const IN_CLOUD = new Set(["google", "google-vertex", "aws-bedrock"]);
/** A provider's answers have at most a few steps. */
const MAX_STEPS = 20;

const camel = (v: unknown, depth = 0): unknown =>
  depth > 4 ? undefined
    : Array.isArray(v) ? v.slice(0, 50).map((x) => camel(x, depth + 1))
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), camel(x, depth + 1)]))
        : v;

export function readUsage(service: string, model: string, usage: unknown, given: PricingConditions = {}): ReadUsage[] {
  const modelId = (IN_CLOUD.has(service) ? lastPart(model) : model) ?? "unknown";
  const u = obj(usage);
  const done = (r: { usage?: UsageQuantity[]; missing?: string | undefined }, conditions = given): ReadUsage[] => {
    const found = r.usage ?? [];
    const missing = r.missing ?? (found.length ? undefined : "no_usage_in_response");
    return [{ modelId, usage: found, ...(missing ? { missing } : {}), conditions }];
  };
  const has = (...keys: string[]) => keys.some((k) => u[k] !== undefined && u[k] !== null);

  const cost = chargedUSD(service, u);
  if (cost !== undefined) return [{ modelId, cost, usage: [], conditions: given }];

  if (has("promptTokenCount", "prompt_token_count", "totalTokenCount", "total_token_count")) {
    // Google's Python package has the same names in another spelling.
    const g = geminiUsage({ usageMetadata: camel(u) });
    return done(g, { ...(g.tier ? { service_tier: g.tier } : {}), ...given });
  }
  // Amazon's Converse. Claude's own usage, from InvokeModel, has other names.
  if (service === "aws-bedrock" && has("inputTokens", "outputTokens")) {
    return done(bedrockUsage({ usage: u }));
  }
  // Cohere says what it bills, which isn't always what the model read.
  const billed = obj(u.billed_units ?? u.billedUnits);
  if (Object.keys(billed).length) {
    const b = obj(camel(billed));
    const other = Object.entries(b).some(([k, v]) => !["inputTokens", "outputTokens", "searchUnits"].includes(k) && count(v) > 0);
    return done({ usage: [...metric(METRICS.inputUncached, b.inputTokens), ...metric(METRICS.output, b.outputTokens), ...metric("search_units", b.searchUnits)], ...(other ? { missing: "usage_partial" } : {}) });
  }
  // Anthropic's own shape, also for Claude in a cloud: cached tokens aren't part of the input.
  if (service === "anthropic" || has("cache_read_input_tokens", "cache_creation_input_tokens")) {
    if (!has("input_tokens", "output_tokens")) return done({});
    if (Array.isArray(u.iterations) && u.iterations.length > MAX_STEPS) return done({ missing: "inconsistent_usage" });
    return anthropicUsage({ model: modelId, usage: u }, modelId, "", undefined).map((o) => ({
      modelId: o.modelId, usage: o.usage, conditions: { ...o.conditions, ...given },
    }));
  }
  if (!has("prompt_tokens", "input_tokens", "promptTokens", "inputTokens")) return done({});
  const withOutput = has("completion_tokens", "output_tokens", "completionTokens", "outputTokens");
  if (service !== "openai") {
    const t = tokens(u);
    const audio = service === "mistral" ? metric("audio_seconds", u.prompt_audio_seconds ?? u.promptAudioSeconds) : [];
    return done({ ...t, usage: [...(t.usage ?? []).filter((q) => withOutput || q.metric !== METRICS.output), ...audio] });
  }
  const inDetails = obj(u.prompt_tokens_details ?? u.input_tokens_details);
  const outDetails = obj(u.completion_tokens_details ?? u.output_tokens_details);
  // Images and transcriptions have prices of their own, for tokens that look the same.
  if (str(u.type) || count(inDetails.image_tokens) + count(outDetails.image_tokens) > 0) return done({ missing: "unsupported_endpoint" });
  const t = openaiTokens(count(u.prompt_tokens ?? u.input_tokens), inDetails, withOutput ? count(u.completion_tokens ?? u.output_tokens) : undefined, outDetails);
  return done({ usage: t.usage, ...(t.consistent ? {} : { missing: "inconsistent_usage" }) });
}
