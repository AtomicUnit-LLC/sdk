import { METRICS, type PricingConditions, type UsageQuantity } from "../schema.js";
import { batchEventId, batchesOf, keep } from "./batches.js";
import { count, isStream, mayHaveBeenBilled, platformOf, tapStream, wrapMethod } from "./observe.js";
import type { AdapterHost, ObservedUsage, WrapOptions } from "./types.js";
import { onCopies, optionsForCopy } from "./watching.js";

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

interface Read {
  usage: UsageQuantity[];
  consistent: boolean;
  /** What a second model did for the same call, at its own price. */
  helper?: { modelId: string; step: string; usage: UsageQuantity[] };
}
type Shape = (data: Obj, params: Obj) => Read | undefined;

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

const some = (metric: string, quantity: number): UsageQuantity[] => (quantity > 0 ? [{ metric, quantity }] : []);

/** Text and images have different prices. Without a split, what comes out of an image model is an image. */
const imageShape: Shape = (d) => {
  const u = obj(d.usage);
  const svg = obj(d.svg_usage);
  const helper = str(svg.model) && {
    modelId: str(svg.model)!, step: "svg",
    // The total also covers any reasoning that isn't in the output count.
    usage: [{ metric: METRICS.inputUncached, quantity: count(svg.input_tokens) }, { metric: METRICS.output, quantity: Math.max(count(svg.output_tokens), count(svg.total_tokens) - count(svg.input_tokens)) }],
  };
  const [input, output] = [count(u.input_tokens), count(u.output_tokens)];
  const imageIn = count(obj(u.input_tokens_details).image_tokens);
  const textOut = count(obj(u.output_tokens_details).text_tokens);
  const usage = [
    ...some(METRICS.inputUncached, input - imageIn), ...some(METRICS.inputImage, imageIn), ...some(METRICS.output, textOut), ...some(METRICS.outputImage, output - textOut),
  ];
  if (!usage.length && !helper) return undefined;
  return { usage, consistent: imageIn <= input && textOut <= output && d.images !== "several", ...(helper ? { helper } : {}) };
};

/** Whisper is charged by the length of the audio, which only the detailed formats give. Other models say what they used. */
const audioTextShape: Shape = (d, params) => {
  const u = obj(d.usage);
  const seconds = u.type === "duration" ? count(u.seconds) : !d.usage && str(params.model)?.startsWith("whisper") ? count(d.duration) : 0;
  if (seconds) return { usage: [{ metric: "audio_seconds", quantity: seconds }], consistent: true };
  if (!count(u.input_tokens)) return undefined;
  return openaiTokens(count(u.input_tokens), obj(u.input_token_details), count(u.output_tokens), {});
};

/** These two are charged by the character. The others by tokens, which the answer, only sound, doesn't give. */
const speechShape: Shape = (_d, params) => {
  const characters = /^tts-1(-|$)/.test(str(params.model) ?? "") ? [...(str(params.input) ?? "")].length : 0;
  return characters ? { usage: [{ metric: "text_characters", quantity: characters }], consistent: true } : undefined;
};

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

const imageStream: StreamRule = {
  read(e, seen) {
    if (e.type !== "image_generation.completed" && e.type !== "image_edit.completed") return false;
    // Whether each of several would give its own usage or that of all isn't documented.
    Object.assign(seen, { model: e.model, usage: e.usage, svg_usage: e.svg_usage }, seen.usage ? { images: "several" } : {});
    return true;
  },
};
const transcriptStream: StreamRule = {
  read(e, seen) {
    if (e.type !== "transcript.text.done") return false;
    seen.usage = e.usage;
    return true;
  },
};

/** A batch says what all its requests used together, once it has ended. */
function observeBatches(client: unknown, host: AdapterHost, opts: WrapOptions): void {
  const { batches } = obj(client);
  const { startedBy, recorded } = batchesOf(host);
  const nothing = () => {};
  wrapMethod(batches, "create", host, () => {
    const context = host.context();
    return { result: (b) => void (str(obj(b).id) && keep(startedBy, str(obj(b).id)!, context)), error: nothing, raw: nothing };
  });
  wrapMethod(batches, "retrieve", host, () => {
    const here = host.context();
    const platform = opts.platform ?? platformOf(client, "api.openai.com");
    return {
      result(data) {
        const b = obj(data);
        const id = str(b.id);
        const status = str(b.status) ?? "";
        if (!id || recorded.has(id) || !["completed", "expired", "cancelled", "failed"].includes(status)) return;
        keep(recorded, id, true);
        const endpoint = str(b.endpoint) ?? "";
        if (endpoint.endsWith("/moderations")) return; // Free.
        const u = obj(b.usage);
        const [input, output] = [count(u.input_tokens), count(u.output_tokens)];
        const done = count(obj(b.request_counts).completed);
        if (!input && !output && !done && (status === "failed" || b.request_counts)) return; // No request was answered, so none is charged.
        // Of images only the total is given, and text and images have different prices.
        const media = /\/(images|videos)(\/|$)/.test(endpoint);
        const t = media || (!input && !output) ? undefined : openaiTokens(input, obj(u.input_tokens_details), endpoint.endsWith("/embeddings") ? undefined : output, obj(u.output_tokens_details));
        const ended = count(b[`${status}_at`]);
        host.emit({
          provider: "openai", modelId: str(b.model) ?? "unknown", operation: "batches",
          usage: t?.usage ?? [],
          status: !t ? "unknown" : t.consistent ? "complete" : "partial",
          ...(!t ? { reason: media ? "unsupported_endpoint" : "no_usage_in_response" } : t.consistent ? {} : { reason: "inconsistent_usage" }),
          conditions: { platform, service_tier: "batch", ...(done > 1 ? { requests: done } : {}) },
          eventId: batchEventId("openai", id),
        }, startedBy.get(id) ?? here, ended ? new Date(ended * 1000) : new Date());
      },
      error: nothing,
      raw: nothing,
    };
  });
}

export function instrumentOpenAI(client: unknown, host: AdapterHost, opts: WrapOptions): boolean {
  const c = obj(client);

  const observe = (resource: unknown, operation: string, shape: Shape, rule?: StreamRule, method = "create"): boolean =>
    wrapMethod(resource, method, host, (args) => {
      const params = obj(args[0]);
      const requested = str(params.model);
      const context = host.context();
      const at = new Date();
      const platform: PricingConditions["platform"] = opts.platform ?? platformOf(client, "api.openai.com");

      /** Without `data`, how the call went isn't known. */
      const report = (data: Obj | undefined, missing: string) => {
        const tier = str(data?.service_tier);
        const conditions: PricingConditions = { platform, ...(tier ? { service_tier: tier } : {}) };
        const base = { provider: "openai", modelId: str(data?.model) ?? requested ?? "unknown", operation, conditions };
        const t = data && shape(data, params);
        const o: ObservedUsage = !t?.usage.length
          ? { ...base, usage: [], status: "unknown", reason: missing }
          : t.consistent
            ? { ...base, usage: t.usage, status: "complete" }
            : { ...base, usage: t.usage, status: "partial", reason: "inconsistent_usage" };
        host.emit(o, context, at);
        if (t?.helper) host.emit({ ...base, modelId: t.helper.modelId, operation: `${operation}:${t.helper.step}`, usage: t.helper.usage, status: "complete" }, context, at);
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
          if (mayHaveBeenBilled(err)) report(undefined, "cancelled_or_timed_out");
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
  observe(c.images, "images.generate", imageShape, imageStream, "generate");
  observe(c.images, "images.edit", imageShape, imageStream, "edit");
  gap(c.images, "createVariation", "images.create_variation");
  const audio = obj(c.audio);
  observe(audio.speech, "audio.speech.create", speechShape);
  observe(audio.transcriptions, "audio.transcriptions.create", audioTextShape, transcriptStream);
  observe(audio.translations, "audio.translations.create", audioTextShape);
  observeBatches(client, host, opts);
  onCopies(client, host, (copy) => instrumentOpenAI(copy, host, optionsForCopy(client, copy, opts)));
  return chat || responses;
}
