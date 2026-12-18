import { METRICS, type PricingConditions, type UsageQuantity } from "../schema.js";
import { count, isStream, mayHaveBeenBilled, platformOf, tapStream, wrapMethod } from "./observe.js";
import type { AdapterHost, ObservedUsage, WrapOptions } from "./types.js";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/**
 * OpenAI's cached, cache-write and audio tokens are PART OF the input total (and audio and reasoning part of the
 * output total). Subtract them so each token is counted, and priced, once. Reasoning tokens stay in the output.
 */
export function openaiTokens(input: number, inDetails: Obj, output: number | undefined, outDetails: Obj): { usage: UsageQuantity[]; consistent: boolean } {
  const cached = count(inDetails.cached_tokens);
  const writes = count(inDetails.cache_write_tokens);
  const split = obj(inDetails.cache_write_tokens_details);
  const w12h = count(split.ttl_12h_tokens);
  // 30 minutes is the default, and the only lifetime outside the Responses API.
  const w30m = Math.max(0, writes - w12h);
  const audioIn = count(inDetails.audio_tokens);
  const uncached = input - cached - writes - audioIn;
  const usage: UsageQuantity[] = [{ metric: METRICS.inputUncached, quantity: Math.max(0, uncached) }];
  const add = (metric: string, quantity: number) => quantity > 0 && usage.push({ metric, quantity });
  add(METRICS.cacheRead, cached);
  add(METRICS.cacheWrite30m, w30m);
  add(METRICS.cacheWrite12h, w12h);
  add(METRICS.inputAudio, audioIn);
  if (output !== undefined) {
    const audioOut = count(outDetails.audio_tokens);
    usage.push({ metric: METRICS.output, quantity: Math.max(0, output - audioOut) });
    add(METRICS.outputAudio, audioOut);
  }
  return { usage, consistent: uncached >= 0 };
}

/** Tools billed per call on top of tokens. Only `search` actions incur the web search fee. */
function responseTools(response: Obj): UsageQuantity[] {
  const totals = new Map<string, number>();
  const add = (metric: string) => totals.set(metric, (totals.get(metric) ?? 0) + 1);
  const preview = Array.isArray(response.tools) && response.tools.some((t) => str(obj(t).type)?.startsWith("web_search_preview"));
  for (const item of Array.isArray(response.output) ? response.output.map(obj) : []) {
    if (item.type === "web_search_call") {
      const action = str(obj(item.action).type);
      if (action === undefined || action === "search") add(preview ? "web_search_preview_requests" : "web_search_requests");
    } else if (item.type === "file_search_call") add("file_search_requests");
    else if (item.type === "code_interpreter_call") add("code_interpreter_calls");
    else if (item.type === "shell_call") add("hosted_shell_calls");
    else if (item.type === "image_generation_call") add("image_generation_calls");
  }
  return [...totals].map(([metric, quantity]) => ({ metric, quantity }));
}

type Shape = (data: Obj) => { usage: UsageQuantity[]; consistent: boolean } | undefined;

const chatShape: Shape = (d) => {
  if (!d.usage) return undefined;
  const u = obj(d.usage);
  return openaiTokens(count(u.prompt_tokens), obj(u.prompt_tokens_details), count(u.completion_tokens), obj(u.completion_tokens_details));
};
const responseShape: Shape = (d) => {
  if (!d.usage) return undefined;
  const u = obj(d.usage);
  const t = openaiTokens(count(u.input_tokens), obj(u.input_tokens_details), count(u.output_tokens), obj(u.output_tokens_details));
  return { ...t, usage: [...t.usage, ...responseTools(d)] };
};
const embeddingShape: Shape = (d) => (d.usage ? openaiTokens(count(obj(d.usage).prompt_tokens), {}, undefined, {}) : undefined);

interface StreamRule {
  /** Merges an event into what is known so far. Returns true on the event that carries the final totals. */
  read(event: Obj, seen: Obj): boolean;
}

const chatStream: StreamRule = {
  read(e, seen) {
    for (const k of ["model", "service_tier"]) if (str(e[k])) seen[k] = e[k];
    if (!e.usage) return false;
    seen.usage = e.usage;
    return true;
  },
};
const responseStream: StreamRule = {
  read(e, seen) {
    const r = obj(e.response);
    for (const k of ["model", "service_tier"]) if (str(r[k])) seen[k] = r[k];
    if (e.type !== "response.completed" && e.type !== "response.incomplete" && e.type !== "response.failed") return false;
    Object.assign(seen, r);
    return true;
  },
};

export function instrumentOpenAI(client: unknown, host: AdapterHost, opts: WrapOptions): boolean {
  const c = obj(client);

  const observe = (resource: unknown, operation: string, shape: Shape, rule?: StreamRule): boolean =>
    wrapMethod(resource, "create", host, (args) => {
      const params = obj(args[0]);
      const requested = str(params.model);
      const context = host.context();
      const at = new Date();
      const platform: PricingConditions["platform"] = opts.platform ?? platformOf(client, "api.openai.com");

      const report = (data: Obj, missing: string) => {
        const tier = str(data.service_tier);
        const conditions: PricingConditions = { platform, ...(tier ? { service_tier: tier } : {}) };
        const base = { provider: "openai", modelId: str(data.model) ?? requested ?? "unknown", operation, conditions };
        const t = shape(data);
        const o: ObservedUsage = !t
          ? { ...base, usage: [], status: "unknown", reason: missing }
          : t.consistent
            ? { ...base, usage: t.usage, status: "complete" }
            : { ...base, usage: t.usage, status: "partial", reason: "inconsistent_usage" };
        host.emit(o, context, at);
      };

      return {
        result(data) {
          if (!isStream(data)) return report(obj(data), params.background === true ? "background_response" : "no_usage_in_response");
          const seen: Obj = {};
          let final = false;
          tapStream(data, (e) => {
            if (rule?.read(obj(e), seen)) final = true;
          }, () => {
            // Chat streams only report usage when the app asks for it, and the request is never changed here.
            const asked = obj(params.stream_options).include_usage === true;
            report(final ? seen : { ...seen, usage: undefined }, operation === "chat.completions.create" && !asked ? "include_usage_not_set" : "stream_interrupted");
          });
        },
        error(err) {
          if (mayHaveBeenBilled(err)) report({}, "cancelled_or_timed_out");
        },
        raw: () => report({}, "raw_response"),
      };
    });

  const gap = (resource: unknown, method: string, operation: string) =>
    wrapMethod(resource, method, host, (args) => {
      const context = host.context();
      const at = new Date();
      const modelId = str(obj(args[0]).model) ?? "unknown";
      const missing = () => host.emit({ provider: "openai", modelId, operation, usage: [], status: "unknown", reason: "unsupported_endpoint", conditions: {} }, context, at);
      return {
        result: missing,
        raw: missing,
        error: () => {},
      };
    });

  const chat = observe(obj(c.chat).completions, "chat.completions.create", chatShape, chatStream);
  const responses = observe(c.responses, "responses.create", responseShape, responseStream);
  observe(c.embeddings, "embeddings.create", embeddingShape);
  gap(c.responses, "compact", "responses.compact");
  gap(c.images, "generate", "images.generate");
  gap(c.images, "edit", "images.edit");
  gap(obj(c.audio).speech, "create", "audio.speech.create");
  gap(obj(c.audio).transcriptions, "create", "audio.transcriptions.create");
  gap(c.batches, "create", "batches.create");
  return chat || responses;
}
