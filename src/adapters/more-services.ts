import { METRICS } from "../schema.js";
import { count } from "./observe.js";
import type { AdapterHost } from "./types.js";
import { addresses, arr, gap, metric, obj, observe, onCall, recipients, sent, str, unknown, type Obj, type Used } from "./watching.js";

// --- AI models, media and speech -----------------------------------------------------------------------------------

function voyage(client: Obj, host: AdapterHost): boolean {
  let ok = false;
  for (const method of ["embed", "multimodalEmbed", "contextualizedEmbed", "rerank"]) {
    const found = observe(client, method, host, (a) => ({
      provider: "voyage", operation: method, modelId: str(obj(a[0]).model), read: (r) => ({ modelId: str(r.model), usage: metric(METRICS.inputUncached, obj(r.usage).totalTokens) }),
    }));
    ok = ok || found;
  }
  return ok;
}

function cartesia(client: Obj, host: AdapterHost): boolean {
  const { tts, stt } = client;
  const watch = (method: string) => observe(tts, method, host, (a) => {
    const request = obj(a[0]);
    const characters = [...(str(request.transcript) ?? "")].length;
    return { provider: "cartesia", operation: `tts.${method}`, modelId: str(request.model_id), read: () => ({ usage: metric("text_characters", characters) }) };
  });
  const ok = watch("generate");
  for (const method of ["generateSSE", "generateSse", "infill"]) watch(method);
  observe(stt, "transcribe", host, (a) => gap("cartesia", "stt.transcribe", str(obj(a[0]).model)));
  return ok;
}

function replicate(client: Obj, host: AdapterHost): boolean {
  /** Predictions begun here whose end hasn't been seen. The end is recorded once, whoever asks and however often. */
  const open = new Set<string>();
  const read = (p: Obj): Used => {
    const seconds = obj(p.metrics).predict_time;
    return { modelId: str(p.model) ?? "unknown", ...(typeof seconds === "number" ? { usage: metric("prediction_seconds", seconds) } : { missing: "no_usage_in_response" }) };
  };
  const ended = (p: Obj) => p.status === "succeeded" || p.status === "failed" || p.status === "canceled";
  const begin = (resource: unknown, operation: string) => observe(resource, "create", host, (a) => {
    const asked = obj(a.at(-1));
    return {
      provider: "replicate", operation, modelId: str(asked.model),
      read(p) {
        if (ended(p)) return read(p);
        // The end goes to a webhook, or run() stops waiting: it is never seen here.
        if (asked.webhook || (asked.wait && p.status === "processing") || !str(p.id)) return { modelId: str(p.model), missing: "unsupported_endpoint" };
        if (open.size >= 10_000) open.delete(open.values().next().value!);
        open.add(str(p.id)!);
        return null;
      },
    };
  });
  const { predictions } = client;
  const ok = begin(predictions, "predictions.create");
  begin(obj(client.deployments).predictions, "deployments.predictions.create");
  const gets = observe(predictions, "get", host, (a) => (!open.has(str(a[0]) ?? "") ? null : { provider: "replicate", operation: "predictions.get", asks: true, read: (p) => (ended(p) && open.delete(str(p.id) ?? "") ? read(p) : null) }));
  observe(client, "stream", host, (a) => gap("replicate", "stream", str(a[0])?.split(":")[0]));
  observe(client.trainings, "create", host, () => gap("replicate", "trainings.create"));
  return ok && gets;
}

// --- Search, scraping and translation ------------------------------------------------------------------------------

const kebab = (s: string): string => s.replace(/[A-Z]+/g, (c) => `-${c.toLowerCase()}`);
const requests = (): Used => ({ usage: [{ metric: "api_requests", quantity: 1 }] });

function apify(client: Obj, host: AdapterHost): boolean {
  const watch = (kind: string) => onCall(client, kind, host, (one, [id]) => {
    observe(one, "call", host, () => ({
      provider: "apify", operation: `${kind}.call`, modelId: str(id),
      read: (run) => (count(run.usageTotalUsd) > 0 ? { cost: count(run.usageTotalUsd) } : unknown("no_usage_in_response")),
    }));
  });
  const ok = watch("actor");
  return watch("task") && ok;
}

function linkup(client: Obj, host: AdapterHost): boolean {
  // The price of a call depends on these settings, so they are in the name.
  const watch = (method: string, name: (p: Obj) => string) => observe(client, method, host, (a) => ({ provider: "linkup", operation: method, modelId: name(obj(a[0])), read: requests }));
  const ok = watch("search", (p) => `search-${str(p.depth) ?? "standard"}${p.outputType === "searchResults" || !p.outputType ? "" : "-answer"}`);
  watch("fetch", (p) => `fetch${p.mode === "pro" ? "-pro" : ""}${p.renderJs === true ? "-js" : ""}${p.schema || p.structuredOutputSchema ? "-schema" : ""}`);
  observe(client, "research", host, () => gap("linkup", "research", "research"));
  observe(client, "createTasks", host, () => gap("linkup", "createTasks", "tasks"));
  return ok;
}

function parallel(client: Obj, host: AdapterHost): boolean {
  // Each answer lists what is charged, by the name it has on the price list.
  const read = (r: Obj): Used | Used[] => {
    const items = arr(r.usage).filter((u) => str(u.name) && count(u.count) > 0);
    return items.length ? items.map((u) => ({ modelId: str(u.name), usage: metric("units", u.count) })) : unknown("no_usage_in_response");
  };
  const watch = (resource: unknown, method: string, operation: string) => observe(resource, method, host, () => ({ provider: "parallel", operation, modelId: operation, read }));
  const ok = watch(client, "search", "search");
  watch(client, "extract", "extract");
  for (const name of ["images", "shopping", "flights", "places"]) watch(obj(client)[name], "search", `${name}.search`);
  const { beta, taskRun } = client;
  watch(beta, "search", "beta.search");
  watch(beta, "extract", "beta.extract");
  observe(taskRun, "create", host, (a) => gap("parallel", "task_run.create", `task-${str(obj(a[0]).processor) ?? "unknown"}`));
  return ok;
}

function scrapingbee(client: Obj, host: AdapterHost): boolean {
  const read = (r: Obj): Used => {
    const headers = obj(r.headers);
    const credits = Number(headers["spb-cost"] ?? headers["spb-auto-cost"] ?? Number.NaN);
    return Number.isFinite(credits) ? { usage: metric("api_credits", credits) } : unknown("no_usage_in_response");
  };
  let ok = false;
  for (const method of ["htmlApi", "get", "post", "googleSearch", "fastSearch", "amazonSearch", "amazonProduct", "amazonPricing", "walmartSearch", "walmartProduct", "chatGPT", "gemini", "youtubeSearch", "youtubeMetadata", "youtubeSubtitles"]) {
    ok = observe(client, method, host, () => ({ provider: "scrapingbee", operation: method, modelId: kebab(method), read })) || ok;
  }
  return ok;
}

function deepl(client: Obj, host: AdapterHost): boolean {
  const billed = (r: unknown): Used => {
    const each = (Array.isArray(r) ? r : [r]).map((x) => obj(x).billedCharacters);
    return each.length && each.every((n) => typeof n === "number") ? { usage: metric("text_characters", each.reduce((n: number, x) => n + count(x), 0)) } : unknown("no_usage_in_response");
  };
  const ok = observe(client, "translateText", host, () => ({ provider: "deepl", operation: "translateText", modelId: "translate", read: billed }));
  observe(client, "translateDocument", host, () => ({ provider: "deepl", operation: "translateDocument", modelId: "translate-document", read: billed }));
  observe(client, "rephraseText", host, () => gap("deepl", "rephraseText", "write"));
  return ok;
}

function googleMaps(client: Obj, host: AdapterHost): boolean {
  const names: Record<string, string> = {
    geocode: "geocoding", reverseGeocode: "geocoding", directions: "directions", elevation: "elevation", timezone: "time-zone", geolocate: "geolocation", placeAutocomplete: "places-autocomplete",
    placeQueryAutocomplete: "places-query-autocomplete", placeDetails: "places-details", findPlaceFromText: "places-find-place", placePhoto: "places-photo", placesNearby: "places-nearby-search",
    textSearch: "places-text-search", nearestRoads: "roads-nearest", snapToRoads: "roads-snap",
  };
  // A refused request is an ordinary answer here, and isn't charged.
  const refused = (r: Obj) => /^(REQUEST_DENIED|INVALID_REQUEST|OVER_QUERY_LIMIT|OVER_DAILY_LIMIT|UNKNOWN_ERROR|MAX_ELEMENTS_EXCEEDED|MAX_DIMENSIONS_EXCEEDED)$/.test(str(obj(r.data).status) ?? "");
  let ok = false;
  for (const [method, modelId] of Object.entries(names)) ok = observe(client, method, host, () => ({ provider: "google-maps", operation: method, modelId, read: (r) => (refused(r) ? null : requests()) })) || ok;
  observe(client, "distancematrix", host, () => ({
    provider: "google-maps", operation: "distancematrix", modelId: "distance-matrix",
    read: (r) => (refused(r) ? null : { usage: metric("matrix_elements", arr(obj(r.data).rows).reduce((n, row) => n + arr(row.elements).length, 0)) }),
  }));
  return ok;
}

// --- Vector databases ----------------------------------------------------------------------------------------------

/** Indexes and namespaces can be one per customer, so their names aren't recorded. */
function pinecone(client: Obj, host: AdapterHost): boolean {
  const read = (r: Obj): Used => {
    const u = obj(r.usage);
    return typeof u.readUnits !== "number" ? unknown("no_usage_in_response")
      : { usage: [{ metric: "read_units", quantity: count(u.readUnits) }, ...metric(METRICS.inputUncached, u.embedTotalTokens), ...metric("rerank_units", u.rerankUnits)] };
  };
  const index = (one: unknown) => {
    for (const method of ["query", "fetch", "fetchByMetadata", "searchRecords", "searchDocuments", "fetchDocuments"]) observe(one, method, host, () => ({ provider: "pinecone", operation: method, modelId: "index", read }));
    onCall(one, "namespace", host, index);
  };
  const ok = onCall(client, "index", host, index);
  onCall(client, "Index", host, index);
  const { inference } = client;
  const model = (a: unknown[]) => str(obj(a[0]).model);
  observe(inference, "embed", host, (a) => ({ provider: "pinecone", operation: "inference.embed", modelId: model(a), read: (r) => ({ modelId: str(r.model), usage: metric(METRICS.inputUncached, obj(r.usage).totalTokens) }) }));
  observe(inference, "rerank", host, (a) => ({ provider: "pinecone", operation: "inference.rerank", modelId: model(a), read: (r) => ({ modelId: str(r.model), usage: metric("rerank_units", obj(r.usage).rerankUnits) }) }));
  return ok;
}

function turbopuffer(client: Obj, host: AdapterHost): boolean {
  const read = (r: Obj): Used => {
    if (!r.billing) return unknown("no_usage_in_response");
    const b = obj(r.billing);
    const q = b.query ? obj(b.query) : b;
    return { usage: [...metric("bytes_written", b.billable_logical_bytes_written), ...metric("bytes_queried", q.billable_logical_bytes_queried), ...metric("bytes_returned", q.billable_logical_bytes_returned)] };
  };
  return onCall(client, "namespace", host, (one) => {
    for (const method of ["query", "multiQuery", "write"]) observe(one, method, host, () => ({ provider: "turbopuffer", operation: method, modelId: "namespace", read }));
  });
}

// --- Messaging -----------------------------------------------------------------------------------------------------

/** All calling codes of one and two digits; the rest have three. */
const CALLING = /^\+(1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|\d{3})\d{4,}$/;
/** What a message's price depends on: its kind and the calling code, such as "sms-44". Never the number. "1" is the US, Canada and the Caribbean. */
function destination(kind: string, to: unknown): string {
  const number = (str(to) ?? "").replace(/[\s().-]/g, "");
  const code = CALLING.exec(number.replace(/^[a-z]+:/i, ""))?.[1];
  return `${/^whatsapp:/i.test(number) ? "whatsapp" : kind}-${code ?? "unknown"}`;
}

function twilio(client: Obj, host: AdapterHost): boolean {
  const ok = observe(client.messages, "create", host, (a) => {
    const m = obj(a[0]);
    const modelId = destination(m.mediaUrl ? "mms" : "sms", m.to);
    return {
      provider: "twilio", operation: "messages.create", modelId,
      read(r) {
        if (!modelId.startsWith("sms")) return { usage: [{ metric: "messages_sent", quantity: 1 }] };
        // Through a Messaging Service it isn't known yet, and 0 is reported.
        return count(Number(r.numSegments)) ? { usage: metric("sms_segments", Number(r.numSegments)) } : unknown("no_usage_in_response");
      },
    };
  }, { answersCallback: true });
  observe(client.calls, "create", host, (a) => gap("twilio", "calls.create", destination("voice", obj(a[0]).to)), { answersCallback: true });
  return ok;
}

function telnyx(client: Obj, host: AdapterHost): boolean {
  return observe(client.messages, "send", host, (a) => {
    const m = obj(a[0]);
    const modelId = destination(m.type === "MMS" || arr(m.media_urls).length ? "mms" : "sms", m.to);
    return {
      provider: "telnyx", operation: "messages.send", modelId,
      read(r) {
        const data = obj(r.data);
        const cost = obj(data.cost);
        if (cost.currency === "USD" && Number(cost.amount) > 0) return { cost: Number(cost.amount) };
        if (!modelId.startsWith("sms")) return { usage: [{ metric: "messages_sent", quantity: 1 }] };
        return count(data.parts) ? { usage: metric("sms_segments", data.parts) } : unknown("no_usage_in_response");
      },
    };
  });
}

// --- Email ---------------------------------------------------------------------------------------------------------

function mailgun(client: Obj, host: AdapterHost): boolean {
  return observe(client.messages, "create", host, (a) => {
    const m = obj(a[1]);
    // Accepted, not sent and not charged.
    if (m["o:testmode"] === true || m["o:testmode"] === "yes" || m["o:testmode"] === "true") return null;
    return { provider: "mailgun", operation: "messages.create", modelId: "email", read: () => sent(recipients(m, "to", "cc", "bcc")) };
  });
}

function brevo(client: Obj, host: AdapterHost): boolean {
  const ok = observe(client.transactionalEmails, "sendTransacEmail", host, (a) => {
    const m = obj(a[0]);
    const versions = arr(m.messageVersions);
    // A version without its own recipients in copy uses the message's.
    const n = versions.length ? versions.reduce((sum, v) => sum + addresses(v.to) + addresses(v.cc ?? m.cc) + addresses(v.bcc ?? m.bcc), 0) : recipients(m, "to", "cc", "bcc");
    if (Object.keys(obj(m.headers)).some((k) => k.toLowerCase() === "x-sib-sandbox")) return null;
    return { provider: "brevo", operation: "transactional_emails.send", modelId: "email", read: () => sent(n) };
  });
  observe(client.transactionalSms, "sendTransacSms", host, (a) => {
    const to = str(obj(a[0]).recipient) ?? "";
    return { provider: "brevo", operation: "transactional_sms.send", modelId: destination("sms", to.startsWith("+") ? to : `+${to.replace(/^00/, "")}`), read: (r) => ({ usage: metric("sms_segments", r.smsCount) }) };
  });
  return ok;
}

function mailersend(client: Obj, host: AdapterHost): boolean {
  const watch = (method: string) => observe(client.email, method, host, (a) => ({
    provider: "mailersend", operation: `email.${method}`, modelId: "email", read: () => sent((Array.isArray(a[0]) ? arr(a[0]) : [obj(a[0])]).reduce((n, m) => n + recipients(m, "to", "cc", "bcc"), 0)),
  }));
  const ok = watch("send");
  watch("sendBulk");
  return ok;
}

// --- Amazon Web Services -------------------------------------------------------------------------------------------

/** One method takes every kind of command, and bundlers change their names: the request and the answer say what it was. */
function ses(client: Obj, host: AdapterHost): boolean {
  const to = (d: unknown) => recipients(obj(d), "ToAddresses", "CcAddresses", "BccAddresses");
  return observe(client, "send", host, (args) => {
    const input = obj(obj(args[0]).input);
    const many = arr(input.BulkEmailEntries ?? (input.DefaultTemplateData !== undefined || input.DefaultTags ? input.Destinations : undefined));
    if (!input.Destination && !input.Destinations && !input.Content && !input.RawMessage && !many.length) return null;
    const call = { provider: "aws-ses", operation: "send", modelId: "email" };
    return {
      ...call,
      read(r) {
        const status = arr(r.BulkEmailEntryResults ?? r.Status);
        if (many.length) {
          const n = many.reduce((sum, m, i) => sum + (!status[i] || /^success$/i.test(str(status[i]!.Status) ?? "") ? to(m.Destination) : 0), 0);
          return n ? sent(n) : null;
        }
        if (!str(r.MessageId)) return null;
        // A raw message can hold its addresses in its own headers.
        return sent(input.Destination ? to(input.Destination) : addresses(input.Destinations));
      },
    };
  });
}

function textract(client: Obj, host: AdapterHost): boolean {
  return observe(client, "send", host, (args) => {
    const input = obj(obj(args[0]).input);
    // Asking for the result of a job, any number of times.
    if (input.JobId) return null;
    const features = Array.isArray(input.FeatureTypes) ? input.FeatureTypes.filter((f) => typeof f === "string").map((f) => f.toLowerCase()).sort().join("-") : "";
    const call = { provider: "aws-textract", operation: "send" };
    return {
      ...call,
      read(r) {
        const modelId = features ? `analyze-${features}` : r.ExpenseDocuments ? "analyze-expense" : r.IdentityDocuments ? "analyze-id" : "detect-text";
        if (r.JobId) return { modelId: features ? modelId : "unknown", missing: "unsupported_endpoint" };
        const pages = obj(r.DocumentMetadata).Pages;
        return typeof pages === "number" ? { modelId, usage: metric("pages", pages) } : null;
      },
    };
  });
}

function polly(client: Obj, host: AdapterHost): boolean {
  return observe(client, "send", host, (args) => {
    const input = obj(obj(args[0]).input);
    if (typeof input.Text !== "string") return null;
    return {
      provider: "aws-polly", operation: "send", modelId: str(input.Engine) ?? "standard",
      read: (r) => ({ usage: metric("text_characters", r.RequestCharacters ?? obj(r.SynthesisTask).RequestCharacters) }),
    };
  });
}

export const MORE_SERVICES = {
  voyage, cartesia, replicate, apify, linkup, parallel, scrapingbee, deepl, "google-maps": googleMaps, pinecone, turbopuffer, twilio, telnyx, mailgun, brevo, mailersend,
  "aws-ses": ses, "aws-textract": textract, "aws-polly": polly,
};
