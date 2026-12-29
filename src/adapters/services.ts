import { METRICS } from "../schema.js";
import { compatible, type Compatible } from "./compatible.js";
import { count } from "./observe.js";
import { MORE_SERVICES } from "./more-services.js";
import type { AdapterHost } from "./types.js";
import { addresses, arr, gap, lastPart, metric, obj, observe, onCopies, onGet, recipients, sent, str, unknown, type Call, type Obj, type Used } from "./watching.js";

/** The services `wrap` measures. One function each; watching.ts has what they share. */

// --- AI models -----------------------------------------------------------------------------------------------------

const ofModality = (details: unknown, modality: string): number => arr(details).filter((d) => d.modality === modality).reduce((n, d) => n + count(d.tokenCount), 0);

/**
 * Google charges for each different search that isn't empty, and up to Gemini 2.5 for a prompt that searched, however
 * often. The answer lists only searches behind a source it cites, so there can have been more (Google's docs, 2026-12-29).
 */
function googleSearches(answer: Obj, modelId: string | undefined): number {
  const queries = arr(answer.candidates).flatMap((c) => { const q = obj(c.groundingMetadata).webSearchQueries; return Array.isArray(q) ? (q as unknown[]) : []; });
  const different = new Set(queries.filter((q) => typeof q === "string" && q.trim())).size;
  return /^gemini-[12][.-]/.test(modelId ?? "") ? Math.min(1, different) : different;
}

/**
 * Gemini: cached tokens are part of the prompt; what tools return and the model's thinking are counted apart, and are
 * charged as input and output. Audio has its own price, and so have generated images.
 */
export function geminiUsage(answer: Obj): Used {
  const modelId = lastPart(str(answer.modelVersion));
  if (!answer.usageMetadata) return { modelId, missing: "no_usage_in_response" };
  const u = obj(answer.usageMetadata);
  const cached = count(u.cachedContentTokenCount);
  const audio = Math.max(0, ofModality(u.promptTokensDetails, "AUDIO") - ofModality(u.cacheTokensDetails, "AUDIO")) + ofModality(u.toolUsePromptTokensDetails, "AUDIO");
  const uncached = count(u.promptTokenCount) + count(u.toolUsePromptTokenCount) - cached - audio;
  const image = ofModality(u.candidatesTokensDetails, "IMAGE");
  const speech = ofModality(u.candidatesTokensDetails, "AUDIO");
  const output = count(u.candidatesTokenCount) + count(u.thoughtsTokenCount) - image - speech;
  const searches = googleSearches(answer, modelId);
  return {
    modelId, tier: str(u.serviceTier),
    usage: [
      { metric: METRICS.inputUncached, quantity: Math.max(0, uncached) }, ...metric(METRICS.cacheRead, cached), ...metric(METRICS.inputAudio, audio),
      { metric: METRICS.output, quantity: Math.max(0, output) }, ...metric(METRICS.outputAudio, speech), ...metric(METRICS.outputImage, image), ...metric("search_queries", searches),
    ],
    ...(uncached < 0 || output < 0 ? { missing: "inconsistent_usage" } : {}),
  };
}

function google(client: Obj, host: AdapterHost): boolean {
  const provider = client.vertexai === true ? "google-vertex" : "google";
  const model = (args: unknown[]) => lastPart(str(obj(args[0]).model));
  const { models } = client;
  // Every request goes through these, also the several that automatic function calling makes for one generateContent.
  const ok = observe(models, "generateContentInternal", host, (a) => ({ provider, operation: "generateContent", modelId: model(a), read: geminiUsage }));
  const stream = observe(models, "generateContentStreamInternal", host, (a) => ({
    provider, operation: "generateContentStream", modelId: model(a), read: geminiUsage,
    event(e, seen) {
      if (str(e.modelVersion)) seen.model = seen.modelVersion = e.modelVersion;
      // Totals so far: the latest replaces the earlier one. Search queries come in any chunk.
      if (e.usageMetadata) seen.usageMetadata = e.usageMetadata;
      const found = arr(e.candidates);
      if (found.some((c) => c.groundingMetadata)) seen.candidates = e.candidates;
      if (found.some((c) => c.finishReason) || obj(e.promptFeedback).blockReason) seen.done = true;
      return !!seen.done && !!seen.usageMetadata;
    },
  }));
  observe(models, "embedContentInternal", host, (a) => ({
    provider, operation: "embedContent", modelId: model(a),
    read: (r) => ({ usage: metric(METRICS.inputUncached, obj(r.usageMetadata).promptTokenCount) }),
  }));
  for (const method of ["generateImages", "generateVideos", "editImage", "upscaleImage"]) observe(models, method, host, (a) => gap(provider, method, model(a)));
  return ok && stream;
}

/** OpenAI's shape: cached tokens are part of the prompt. */
export function chatTokens(u: Obj): Used {
  const cached = count(obj(u.prompt_tokens_details).cached_tokens);
  const uncached = count(u.prompt_tokens) - cached;
  return {
    usage: [{ metric: METRICS.inputUncached, quantity: Math.max(0, uncached) }, ...metric(METRICS.cacheRead, cached), { metric: METRICS.output, quantity: count(u.completion_tokens) }],
    ...(uncached < 0 ? { missing: "inconsistent_usage" } : {}),
  };
}

function groq(client: Obj, host: AdapterHost): boolean {
  const provider = "groq";
  const model = (args: unknown[]) => str(obj(args[0]).model);
  const ok = observe(obj(client.chat).completions, "create", host, (a) => ({
    provider, operation: "chat.completions.create", modelId: model(a),
    read(r) {
      const base = { modelId: str(r.model), tier: str(r.service_tier) };
      const x = obj(r.x_groq);
      // Compound systems use several models, each at its own price.
      const parts = arr(obj(r.usage_breakdown ?? x.usage_breakdown).models).filter((p) => str(p.model) && p.usage);
      if (parts.length) return parts.map((p) => ({ ...base, ...chatTokens(obj(p.usage)), modelId: str(p.model) }));
      const usage = r.usage ?? x.usage;
      return usage ? { ...base, ...chatTokens(obj(usage)) } : { ...base, missing: "no_usage_in_response" };
    },
    event(e, seen) {
      for (const k of ["model", "service_tier"]) if (str(e[k])) seen[k] = e[k];
      const x = obj(e.x_groq);
      if (e.usage_breakdown ?? x.usage_breakdown) seen.usage_breakdown = e.usage_breakdown ?? x.usage_breakdown;
      if (!(e.usage ?? x.usage)) return false;
      seen.usage = e.usage ?? x.usage;
      return true;
    },
  }));
  observe(client.embeddings, "create", host, (a) => ({ provider, operation: "embeddings.create", modelId: model(a), read: (r) => ({ modelId: str(r.model), usage: metric(METRICS.inputUncached, obj(r.usage).prompt_tokens) }) }));
  const audio = obj(client.audio);
  for (const [name, r] of [["transcriptions", audio.transcriptions], ["translations", audio.translations], ["speech", audio.speech]] as const) observe(r, "create", host, (a) => gap(provider, `audio.${name}.create`, model(a)));
  observe(client.batches, "create", host, () => gap(provider, "batches.create"));
  return ok;
}

function mistral(client: Obj, host: AdapterHost): boolean {
  const provider = "mistral";
  const read = (r: Obj): Used => {
    if (!r.usage) return { modelId: str(r.model), missing: "no_usage_in_response" };
    const u = obj(r.usage);
    const cached = count(obj(u.promptTokensDetails).cachedTokens);
    const uncached = count(u.promptTokens) - cached;
    return {
      modelId: str(r.model), tier: str(u.serviceTier),
      usage: [{ metric: METRICS.inputUncached, quantity: Math.max(0, uncached) }, ...metric(METRICS.cacheRead, cached), ...metric("audio_seconds", u.promptAudioSeconds), { metric: METRICS.output, quantity: count(u.completionTokens) }],
      ...(uncached < 0 ? { missing: "inconsistent_usage" } : {}),
    };
  };
  const event = (e: Obj, seen: Obj) => {
    const d = obj(e.data);
    if (str(d.model)) seen.model = d.model;
    if (!d.usage) return false;
    seen.usage = d.usage;
    return true;
  };
  const watch = (resource: unknown, name: string, method: string, withStream: boolean) =>
    observe(resource, method, host, (a) => ({ provider, operation: `${name}.${method}`, modelId: str(obj(a[0]).model), read, ...(withStream ? { event } : {}) }));
  const ok = watch(client.chat, "chat", "complete", false);
  for (const name of ["chat", "fim", "agents"]) {
    for (const [method, streams] of [["complete", false], ["parse", false], ["stream", true], ["parseStream", true]] as const) if (name !== "chat" || method !== "complete") watch(client[name], name, method, streams);
  }
  observe(client.embeddings, "create", host, (a) => ({ provider, operation: "embeddings.create", modelId: str(obj(a[0]).model), read: (r) => ({ modelId: str(r.model), usage: metric(METRICS.inputUncached, obj(r.usage).promptTokens) }) }));
  observe(client.ocr, "process", host, (a) => ({ provider, operation: "ocr.process", modelId: str(obj(a[0]).model), read: (r) => ({ modelId: str(r.model), usage: metric("pages", obj(r.usageInfo).pagesProcessed) }) }));
  return ok;
}

/** Cohere states what it bills, which isn't always what the model read. */
function cohere(client: Obj, host: AdapterHost): boolean {
  const provider = "cohere";
  const read = (r: Obj): Used => {
    const billed = obj(obj(r.usage ?? r.meta).billedUnits);
    const usage = [...metric(METRICS.inputUncached, billed.inputTokens), ...metric(METRICS.output, billed.outputTokens), ...metric("search_units", billed.searchUnits)];
    const other = Object.entries(billed).some(([k, v]) => !["inputTokens", "outputTokens", "searchUnits"].includes(k) && count(v) > 0);
    return { usage, ...(other ? { missing: "usage_partial" } : {}) };
  };
  const event = (e: Obj, seen: Obj) => {
    if (e.type === "message-end") seen.usage = obj(e.delta).usage;
    else if (e.eventType === "stream-end") seen.meta = obj(e.response).meta;
    return !!(seen.usage ?? seen.meta);
  };
  let ok = false;
  for (const c of [client, client.v2]) {
    for (const method of ["chat", "chatStream", "embed", "rerank"]) {
      ok = observe(c, method, host, (a) => ({ provider, operation: method, modelId: str(obj(a[0]).model), read, ...(method === "chatStream" ? { event } : {}) })) || ok;
    }
  }
  return ok;
}

/** What Amazon's Converse answered with. */
export function bedrockUsage(r: Obj): Used {
  if (!r.usage) return unknown("unsupported_endpoint");
  const u = obj(r.usage);
  const [input, output, cached, writes] = [count(u.inputTokens), count(u.outputTokens), count(u.cacheReadInputTokens), count(u.cacheWriteInputTokens)];
  const total = count(u.totalTokens);
  // Whether cached tokens are part of the input differs; the total says which.
  const apart = total === input + output + cached + writes;
  const within = total === input + output && input >= cached + writes;
  const ttl = (v: string) => arr(u.cacheDetails).filter((d) => d.ttl === v).reduce((n, d) => n + count(d.inputTokens), 0);
  const [w5m, w1h] = [ttl("5m"), ttl("1h")];
  return {
    tier: str(obj(r.serviceTier).type),
    usage: [
      { metric: METRICS.inputUncached, quantity: apart || !within ? input : input - cached - writes }, ...metric(METRICS.cacheRead, cached),
      ...metric(METRICS.cacheWrite5m, w5m), ...metric(METRICS.cacheWrite1h, w1h), ...metric(METRICS.cacheWriteUnspecified, writes - w5m - w1h), { metric: METRICS.output, quantity: output },
    ],
    ...(apart || within ? {} : { missing: "inconsistent_usage" }),
  };
}

function bedrock(client: Obj, host: AdapterHost): boolean {
  // One method takes every kind of command; only those that name a model are calls to one.
  return observe(client, "send", host, (args) => {
    const input = obj(obj(args[0]).input);
    const id = str(input.modelId);
    if (!id) return null;
    const call: Call = {
      provider: "aws-bedrock", operation: "converse", modelId: lastPart(id), read: bedrockUsage,
      event(e, seen) {
        if (!e.metadata) return false;
        Object.assign(seen, obj(e.metadata));
        return true;
      },
    };
    return call;
  }, { streamIn: (answer) => obj(answer).stream });
}

// --- Search and scraping -------------------------------------------------------------------------------------------

function tavily(client: Obj, host: AdapterHost): boolean {
  const watch = (method: string, model: (args: unknown[]) => string) => observe(client, method, host, (a) => ({
    provider: "tavily", operation: method, modelId: model(a),
    read: (r) => (obj(r.usage).credits === undefined ? unknown("usage_not_requested") : { usage: [{ metric: "api_credits", quantity: count(obj(r.usage).credits) }] }),
  }));
  const ok = watch("search", (a) => `search-${str(obj(a[1]).searchDepth) ?? "basic"}`);
  watch("extract", (a) => `extract-${str(obj(a[1]).extractDepth) ?? "basic"}`);
  for (const method of ["crawl", "map", "research"]) watch(method, () => method);
  return ok;
}

function exa(client: Obj, host: AdapterHost): boolean {
  const watch = (method: string, modelId: string, streams = false) => observe(client, method, host, () => ({
    provider: "exa", operation: method, modelId,
    read(r) {
      const total = obj(r.costDollars).total;
      return typeof total === "number" && Number.isFinite(total) && total >= 0 ? { cost: total } : unknown("no_usage_in_response");
    },
    ...(streams ? { event: (e: Obj, seen: Obj) => !!e.costDollars && !!(seen.costDollars = e.costDollars) } : {}),
  }));
  const ok = watch("search", "search");
  for (const [method, model] of [["searchAndContents", "search"], ["findSimilar", "find-similar"], ["findSimilarAndContents", "find-similar"], ["getContents", "contents"], ["answer", "answer"]] as const) watch(method, model);
  watch("streamSearch", "search", true);
  watch("streamAnswer", "answer", true);
  return ok;
}

function firecrawl(client: Obj, host: AdapterHost): boolean {
  const credits = (r: Obj): Used => {
    const n = r.creditsUsed ?? obj(r.metadata).creditsUsed;
    return typeof n === "number" ? { usage: [{ metric: "api_credits", quantity: count(n) }] } : unknown("no_usage_in_response");
  };
  const watch = (method: string, modelId: string) => observe(client, method, host, () => ({ provider: "firecrawl", operation: method, modelId, read: credits }));
  const ok = watch("scrape", "scrape");
  // The `start` methods return before anything is known, and their jobs are asked about any number of times.
  for (const [method, model] of [["parse", "parse"], ["search", "search"], ["map", "map"], ["crawl", "crawl"], ["startCrawl", "crawl"], ["batchScrape", "batch-scrape"], ["startBatchScrape", "batch-scrape"], ["extract", "extract"], ["startExtract", "extract"], ["agent", "agent"], ["startAgent", "agent"]] as const) watch(method, model);
  return ok;
}

// --- Email ---------------------------------------------------------------------------------------------------------

function resend(client: Obj, host: AdapterHost): boolean {
  const watch = (resource: unknown, operation: string, read: (args: unknown[]) => Used) =>
    // A refused email is an ordinary answer here, with an error and no data.
    observe(resource, operation.split(".")[1]!, host, (a) => ({ provider: "resend", operation, modelId: "email", read: (r) => (r.data ? read(a) : null) }));
  // emails.send and batch.send call these.
  const ok = watch(client.emails, "emails.create", (a) => sent(recipients(obj(a[0]), "to", "cc", "bcc")));
  watch(client.batch, "batch.create", (a) => sent(arr(a[0]).reduce((n, m) => n + recipients(m, "to", "cc", "bcc"), 0)));
  watch(client.broadcasts, "broadcasts.send", () => unknown("unsupported_endpoint"));
  return ok;
}

function postmark(client: Obj, host: AdapterHost): boolean {
  const accepted = (r: Obj) => r.ErrorCode === 0 || r.ErrorCode === undefined;
  const one = (method: string) => observe(client, method, host, (a) => ({
    provider: "postmark", operation: method, modelId: "email", read: (r) => (accepted(r) ? sent(recipients(obj(a[0]), "To", "Cc", "Bcc")) : null),
  }));
  const ok = one("sendEmail");
  one("sendEmailWithTemplate");
  for (const method of ["sendEmailBatch", "sendEmailBatchWithTemplates"]) {
    observe(client, method, host, (a) => ({
      provider: "postmark", operation: method, modelId: "email",
      read(r) {
        // One answer for each message, in order.
        const each = Array.isArray(r) ? arr(r) : null;
        const n = arr(a[0]).reduce((sum, m, i) => sum + (!each || (each[i] && accepted(each[i])) ? recipients(m, "To", "Cc", "Bcc") : 0), 0);
        return n ? sent(n) : null;
      },
    }));
  }
  observe(client, "sendBulkEmail", host, () => gap("postmark", "sendBulkEmail", "email"));
  return ok;
}

function sendgrid(client: Obj, host: AdapterHost): boolean {
  return observe(client, "send", host, (args) => {
    // A list is sent by calling this method for each one.
    if (Array.isArray(args[0])) return null;
    const m = obj(args[0]);
    if (obj(obj(m.mailSettings ?? m.mail_settings).sandboxMode ?? obj(m.mailSettings ?? m.mail_settings).sandbox_mode).enable === true) return null;
    const each = arr(m.personalizations);
    const separately = args[1] === true || m.isMultiple === true;
    const n = each.length ? each.reduce((sum, p) => sum + recipients(p, "to", "cc", "bcc"), 0)
      : separately ? addresses(m.to) * (1 + recipients(m, "cc", "bcc")) : recipients(m, "to", "cc", "bcc");
    // With a callback the promise says nothing about how it went.
    return { provider: "sendgrid", operation: "send", modelId: "email", read: (r) => (Array.isArray(r) && obj(r[0]).statusCode !== undefined ? sent(n) : unknown("no_usage_in_response")) };
  });
}

// --- Speech --------------------------------------------------------------------------------------------------------

function deepgram(client: Obj, host: AdapterHost): boolean {
  const instrument = (v1: unknown) => {
    const media = obj(v1).media;
    const watch = (method: string, options: number) => observe(media, method, host, (a) => {
      const o = obj(a[options]);
      return {
        provider: "deepgram", operation: `listen.${method}`, modelId: str(o.model),
        read(r) {
          const m = obj(r.metadata);
          // With `multichannel` each channel is transcribed, and charged, on its own.
          const channels = o.multichannel === true || o.multichannel === "true" ? Math.max(1, count(m.channels)) : 1;
          return { usage: metric("audio_seconds", count(m.duration) * channels) };
        },
      };
    });
    const ok = watch("transcribeUrl", 0);
    return watch("transcribeFile", 1) && ok;
  };
  const listen = client.listen;
  // Newer versions make a new object each time `listen.v1` is read.
  if (!instrument(obj(listen).v1)) return false;
  onGet(listen, "v1", host, instrument);
  return true;
}

function assemblyai(client: Obj, host: AdapterHost): boolean {
  return observe(client.transcripts, "transcribe", host, (a) => ({
    provider: "assemblyai", operation: "transcripts.transcribe", modelId: str(obj(a[0]).speech_model),
    read(r) {
      if (r.status === "error") return null;
      const modelId = str(r.speech_model_used) ?? str(r.speech_model);
      return { modelId, usage: metric("audio_seconds", r.audio_duration), ...(count(r.audio_channels) > 1 ? { missing: "usage_partial" } : {}) };
    },
  }));
}

function elevenlabs(client: Obj, host: AdapterHost): boolean {
  let ok = false;
  for (const [name, of] of [["textToSpeech", (a: unknown[]) => [obj(a[1])]], ["textToDialogue", (a: unknown[]) => arr(obj(a[0]).inputs)]] as const) {
    for (const method of ["convert", "stream", "convertWithTimestamps", "streamWithTimestamps"]) {
      const found = observe(client[name], method, host, (a) => {
        const request = obj(name === "textToSpeech" ? a[1] : a[0]);
        // Only how long the text is. Characters, not the pairs some of them take in memory.
        const characters = of(a).reduce((n, x) => n + [...(str(x.text) ?? "")].length, 0);
        return { provider: "elevenlabs", operation: `${name}.${method}`, modelId: str(request.modelId), read: () => ({ usage: metric("text_characters", characters) }) };
      });
      ok = ok || (found && name === "textToSpeech");
    }
  }
  return ok;
}

const like = (provider: Compatible) => (client: Obj, host: AdapterHost): boolean => compatible(provider, client, host);
const SERVICES = {
  openrouter: like("openrouter"), together: like("together"), fireworks: like("fireworks"), deepseek: like("deepseek"), xai: like("xai"), perplexity: like("perplexity"), cerebras: like("cerebras"),
   google, groq, mistral, cohere, "aws-bedrock": bedrock, tavily, exa, firecrawl, resend, postmark, sendgrid, deepgram, assemblyai, elevenlabs,
  ...MORE_SERVICES,
};
/** The services `wrap` measures, by their id in the service list. Vertex AI is `google`: the client knows which it uses. */
export type ServiceName = keyof typeof SERVICES;
export const SERVICE_NAMES = Object.keys(SERVICES) as ServiceName[];

export function instrumentService(service: ServiceName, client: unknown, host: AdapterHost): boolean {
  if (!Object.hasOwn(SERVICES, service) || !SERVICES[service](obj(client), host)) return false;
  onCopies(client, host, (copy) => instrumentService(service, copy, host));
  return true;
}
