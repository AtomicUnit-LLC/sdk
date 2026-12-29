import { GetDocumentAnalysisCommand, AnalyzeDocumentCommand, DetectDocumentTextCommand, StartDocumentAnalysisCommand } from "@aws-sdk/client-textract";
import { DescribeVoicesCommand, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { SendEmailCommand as SendEmailV1Command, SESClient } from "@aws-sdk/client-ses";
import { GetAccountCommand, SendBulkEmailCommand, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { EmailParams, Recipient, Sender } from "mailersend";
import geocoding from "@mapbox/mapbox-sdk/services/geocoding";
import matrix from "@mapbox/mapbox-sdk/services/matrix";
import tokens_ from "@mapbox/mapbox-sdk/services/tokens";
import { Client as XClient } from "@xdevplatform/xdk";
import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { chargedUSD, tokens } from "../src/adapters/compatible.js";
import { answer, answers, base, calls, read, recorded, SECRET, wrapped } from "./service-clients.js";
import { harness } from "./support.js";

const ask = { model: "maker/model", messages: [{ role: "user" as const, content: SECRET }] };
const used = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 } };
const choice = { index: 0, finish_reason: "stop", message: { role: "assistant", content: SECRET }, logprobs: null };
const chat = (usage: unknown = used, over: object = {}) => ({ id: "1", object: "chat.completion", created: 1, model: "maker/model-1", system_fingerprint: null, choices: [choice], usage, ...over });
const chunk = (usage?: unknown, finish: string | null = null) => ({ id: "1", object: "chat.completion.chunk", created: 1, model: "maker/model-1", choices: [{ index: 0, delta: { role: "assistant", content: "a" }, finish_reason: finish }], ...(usage ? { usage } : {}) });
const full = (provider: string) => ({ provider, model: "maker/model-1", status: "complete", input_uncached_tokens: 60, input_cache_read_tokens: 40, output_tokens: 20 });
const charged = (provider: string, model: string, cost: string) => ({ provider, model, cost, currency: "USD" });

describe("providers that answer like OpenAI", () => {
  it.each(["together", "cerebras", "fireworks", "deepseek"] as const)("%s: tokens of an answer and of a stream", async (name) => {
    const h = wrapped(name);
    const client = h.client as OpenAI;
    answer({ json: chat() });
    expect((await client.chat.completions.create(ask)).choices[0]!.message.content).toBe(SECRET);
    answer({ sse: [chunk(), chunk(undefined, "stop"), { ...chunk(used), choices: [] }, "[DONE]"] });
    expect(await read(await client.chat.completions.create({ ...ask, stream: true, stream_options: { include_usage: true } }))).toHaveLength(3);
    // Some count along in every chunk: only the last count is a total.
    answer({ sse: [chunk({ prompt_tokens: 100, completion_tokens: 1 }), chunk(used, "stop"), "[DONE]"] });
    expect(await read(await client.chat.completions.create({ ...ask, stream: true }))).toHaveLength(2);
    expect(await recorded(h)).toEqual([full(name), full(name), full(name)]);
  });

  it("counts the client's own helpers once", async () => {
    const h = wrapped("deepseek");
    answer({ json: chat() });
    await h.client.chat.completions.parse(ask);
    answer({ sse: [chunk(), { ...chunk(used, "stop") }, "[DONE]"] });
    await h.client.chat.completions.stream(ask).finalChatCompletion();
    expect(await recorded(h)).toEqual([full("deepseek"), full("deepseek")]);
  });

  it("says why a stream has no totals", async () => {
    const h = wrapped("deepseek");
    const model = { provider: "deepseek", model: "maker/model-1", status: "unknown" };
    answer({ sse: [chunk(), chunk(undefined, "stop"), "[DONE]"] });
    await read(await h.client.chat.completions.create({ ...ask, stream: true }));
    answer({ sse: [chunk({ prompt_tokens: 100, completion_tokens: 1 }), chunk(used, "stop"), "[DONE]"] });
    for await (const _ of await h.client.chat.completions.create({ ...ask, stream: true })) break;
    answer({ sse: [chunk()], cut: true });
    await read(await h.client.chat.completions.create({ ...ask, stream: true })).catch(() => undefined);
    expect(await recorded(h)).toEqual([{ ...model, reason: "include_usage_not_set" }, { ...model, reason: "stream_interrupted" }, { ...model, reason: "stream_interrupted" }]);
  });

  it("deepseek: cached tokens by their own name", () => {
    expect(tokens({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_cache_hit_tokens: 70, prompt_cache_miss_tokens: 30, completion_tokens_details: { reasoning_tokens: 15 } }).usage).toEqual([
      { metric: "input_uncached_tokens", quantity: 30 }, { metric: "input_cache_read_tokens", quantity: 70 }, { metric: "output_tokens", quantity: 20 },
    ]);
  });

  it("adds reasoning only where the total says it comes on top", () => {
    const u = { prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 30 } };
    expect(tokens({ ...u, total_tokens: 45 }).usage!.at(-1)).toEqual({ metric: "output_tokens", quantity: 35 });
    expect(tokens({ ...u, completion_tokens: 35, total_tokens: 45 }).usage!.at(-1)).toEqual({ metric: "output_tokens", quantity: 35 });
  });

  it("xai: what it charged, for chats, responses and streams", async () => {
    const h = wrapped("xai");
    const usage = { input_tokens: 100, output_tokens: 20, total_tokens: 120, cost_in_usd_ticks: 25_000_000 };
    const response = { id: "1", object: "response", model: "grok-5", status: "completed", output: [], usage };
    answer({ json: response });
    await h.client.responses.create({ model: "grok-5", input: SECRET });
    answer({ sse: [{ type: "response.created", response: { ...response, usage: null } }, { type: "response.completed", response }] });
    expect(await read(await h.client.responses.create({ model: "grok-5", input: SECRET, stream: true }))).toHaveLength(2);
    answer({ json: chat({ ...used, cost_in_usd_ticks: 10_000_000_000 }) });
    await h.client.chat.completions.create(ask);
    // Without a charge, the tokens.
    answer({ json: chat() });
    await h.client.chat.completions.create(ask);
    expect(await recorded(h)).toEqual([charged("xai", "grok-5", "0.0025"), charged("xai", "grok-5", "0.0025"), charged("xai", "maker/model-1", "1"), full("xai")]);
  });

  it("perplexity: what it charged, and searches", async () => {
    const h = wrapped("perplexity");
    const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: { input_tokens_cost: 0.001, output_tokens_cost: 0.002, total_cost: 0.008 } };
    answer({ json: chat(usage, { model: "sonar-pro" }) });
    await h.client.chat.completions.create({ ...ask, model: "sonar-pro" });
    answer({ sse: [{ ...chunk({ ...usage, cost: { total_cost: 0.001 } }), model: "sonar-pro" }, { ...chunk(usage, "stop"), model: "sonar-pro" }] });
    await read(await h.client.chat.completions.create({ ...ask, model: "sonar-pro", stream: true }));
    answer({ json: { id: "1", results: [] } });
    await h.client.search.create({ query: SECRET });
    expect(await recorded(h)).toEqual([charged("perplexity", "sonar-pro", "0.008"), charged("perplexity", "sonar-pro", "0.008"), { provider: "perplexity", model: "search", status: "complete", api_requests: 1 }]);
  });

  it("openrouter: what it charged, with its own client and with OpenAI's", async () => {
    const h = wrapped("openrouter");
    answer({ json: chat({ ...used, cost: 0.0123 }) });
    expect(((await h.client.chat.send({ chatRequest: ask })) as { choices: { message: { content: string } }[] }).choices[0]!.message.content).toBe(SECRET);
    answer({ sse: [chunk(), chunk(undefined, "stop"), { ...chunk({ ...used, cost: 0.0123 }), choices: [] }, "[DONE]"] });
    await read((await h.client.chat.send({ chatRequest: { ...ask, stream: true } })) as unknown as AsyncIterable<unknown>);
    answer({ json: { id: "1", object: "list", model: "maker/embed", data: [], usage: { prompt_tokens: 5, total_tokens: 5, cost: 0.0001 } } });
    await h.client.embeddings.generate({ requestBody: { model: "maker/embed", input: SECRET } });
    const other = h.sdk.wrap("openrouter", new OpenAI({ apiKey: "k", baseURL: base, maxRetries: 0 }));
    answer({ json: chat({ ...used, cost: 0.0123 }) });
    await other.chat.completions.create(ask);
    expect(await recorded(h)).toEqual([charged("openrouter", "maker/model-1", "0.0123"), charged("openrouter", "maker/model-1", "0.0123"), charged("openrouter", "maker/embed", "0.0001"), charged("openrouter", "maker/model-1", "0.0123")]);
  });

  it("openrouter: tokens when the owner pays the model's provider", () => {
    expect(chargedUSD("openrouter", { cost: 0.001, is_byok: true })).toBeUndefined();
    expect(chargedUSD("openrouter", { cost: 0.001, is_byok: false })).toBe(0.001);
    expect(chargedUSD("openrouter", { cost: 0 })).toBeUndefined();
  });

  it("openrouter: takes a fee for a fee where the answer doesn't say whose key it was", async () => {
    // As in OpenRouter's documentation: no is_byok, and a cost of 5% of what the model's provider charged.
    expect(chargedUSD("openrouter", { cost: 0.95, cost_details: { upstream_inference_cost: 19 } })).toBeUndefined();
    expect(chargedUSD("openrouter", { cost: 0.95, costDetails: { upstreamInferenceCost: 19 } })).toBeUndefined();
    // OpenRouter's own key: the same amount, a little off, none given, or said outright.
    expect(chargedUSD("openrouter", { cost: 0.000484, costDetails: { upstreamInferenceCost: 0.000484 } })).toBe(0.000484);
    expect(chargedUSD("openrouter", { cost: 0.9, cost_details: { upstream_inference_cost: 1 } })).toBe(0.9);
    expect(chargedUSD("openrouter", { cost: 0.95, cost_details: { upstream_inference_cost: null } })).toBe(0.95);
    expect(chargedUSD("openrouter", { cost: 0.95, is_byok: false, cost_details: { upstream_inference_cost: 19 } })).toBe(0.95);
    const h = wrapped("openrouter");
    const other = h.sdk.wrap("openrouter", new OpenAI({ apiKey: "k", baseURL: base, maxRetries: 0 }));
    const fee = { ...used, cost: 0.95, cost_details: { upstream_inference_cost: 19, upstream_inference_prompt_cost: 18, upstream_inference_completions_cost: 1 } };
    answer({ json: chat(fee) });
    await h.client.chat.send({ chatRequest: ask });
    answer({ json: chat(fee) });
    await other.chat.completions.create(ask);
    expect(await recorded(h)).toEqual([full("openrouter"), full("openrouter")]);
  });

  it("shows pictures, video and speech as gaps", async () => {
    const h = wrapped("together");
    answer({ json: { id: "1", model: "flux", object: "list", data: [{ index: 0, url: "u" }] } });
    await h.client.images.generate({ model: "flux", prompt: SECRET } as never);
    expect(await recorded(h)).toEqual([{ provider: "together", model: "flux", status: "unknown", reason: "unsupported_endpoint" }]);
  });
});

describe("AI services", () => {
  it("voyage: tokens of embeddings and rerank", async () => {
    const h = wrapped("voyage");
    answer({ json: { object: "list", data: [], model: "voyage-4", usage: { total_tokens: 12 } } });
    await h.client.embed({ model: "voyage-4", input: SECRET });
    answer({ json: { object: "list", data: [], model: "rerank-3", usage: { total_tokens: 26 } } });
    await h.client.rerank({ model: "rerank-3", query: SECRET, documents: [SECRET] });
    expect(await recorded(h)).toEqual([["voyage-4", 12], ["rerank-3", 26]].map(([model, n]) => ({ provider: "voyage", model, status: "complete", input_uncached_tokens: n })));
  });

  it("cartesia: characters of the text", async () => {
    const h = wrapped("cartesia");
    answer({ type: "audio/wav", bytes: Buffer.from("SOUND") });
    const r = await h.client.tts.generate({ model_id: "sonic-4", transcript: "SECRET 👋", voice: { mode: "id", id: "v" }, output_format: { container: "wav", encoding: "pcm_s16le", sample_rate: 8000 } });
    expect(Buffer.from(await r.arrayBuffer()).toString()).toBe("SOUND");
    expect(await recorded(h)).toEqual([{ provider: "cartesia", model: "sonic-4", status: "complete", text_characters: 8 }]);
  });

  describe("replicate", () => {
    const p = (status: string, over: object = {}) => ({ id: "p1", model: "o/m", version: "v", status, input: {}, output: [SECRET], urls: { get: `${base}/get`, cancel: "", stream: `${base}/stream` }, ...over });
    const end = (id = "p1") => p("succeeded", { id, metrics: { predict_time: 2.5 } });
    const seconds = { provider: "replicate", model: "o/m", status: "complete", prediction_seconds: 2.5 };
    const gap = { provider: "replicate", model: "o/m", status: "unknown", reason: "unsupported_endpoint" };
    const input = { prompt: SECRET };

    it("counts seconds once, however the app waits", async () => {
      const h = wrapped("replicate");
      answer({ json: end() });
      await h.client.run("o/m", { input });
      let n = 0;
      answers(() => ({ json: n++ < 2 ? p("starting") : end() }));
      await h.client.run("o/m", { input, wait: { mode: "poll", interval: 5 } });
      n = 0;
      await h.client.wait(await h.client.predictions.create({ model: "o/m", input }), { interval: 5 });
      // An app that asks by itself, and asks again later.
      n = 0;
      await h.client.predictions.create({ model: "o/m", input });
      for (let i = 0; i < 4; i++) await h.client.predictions.get("p1");
      expect(await recorded(h)).toEqual([seconds, seconds, seconds, seconds]);
    });

    it("counts a failed prediction, and gives the app its failure", async () => {
      const h = wrapped("replicate");
      let n = 0;
      answers(() => ({ json: n++ ? p("failed", { error: "no", metrics: { predict_time: 2.5 } }) : p("starting") }));
      await expect(h.client.run("o/m", { input })).rejects.toThrow("Prediction failed");
      expect(await recorded(h)).toEqual([seconds]);
    });

    it("shows a prediction whose end it won't see as a gap, and one of another process not at all", async () => {
      const h = wrapped("replicate");
      answer({ json: p("processing") });
      await h.client.run("o/m", { input });
      await h.client.predictions.create({ model: "o/m", input, webhook: "https://x.test/SECRET" });
      answer({ json: end("other") });
      await h.client.predictions.get("other");
      h.client.stream("o/m:v", { input });
      expect(await recorded(h)).toEqual([gap, gap, gap]);
    });
  });
});

describe("search, scraping, translation and maps", () => {
  it("apify: what a finished run cost", async () => {
    const h = wrapped("apify");
    const at = "2026-12-16T00:00:00.000Z";
    const run = {
      id: "r1", actId: "a", userId: "u", startedAt: at, finishedAt: at, status: "SUCCEEDED", meta: { origin: "API" }, stats: { restartCount: 0, resurrectCount: 0, computeUnits: 0.1 },
      options: { build: "latest", timeoutSecs: 1, memoryMbytes: 1024, diskMbytes: 2048 }, buildId: "b", defaultKeyValueStoreId: "k", defaultDatasetId: "d", defaultRequestQueueId: "q", usageTotalUsd: 0.042,
    };
    answer({ json: { data: run } });
    expect((await h.client.actor("apify/web-scraper").call({ startUrls: [SECRET] })).id).toBe("r1");
    await h.client.task("me/nightly").call();
    expect(await recorded(h)).toEqual([charged("apify", "apify/web-scraper", "0.042"), charged("apify", "me/nightly", "0.042")]);
  });

  it("linkup: calls by what their price depends on", async () => {
    const h = wrapped("linkup");
    answer({ json: { results: [], answer: SECRET, sources: [] } });
    await h.client.search({ query: SECRET, depth: "deep", outputType: "sourcedAnswer" });
    await h.client.search({ query: SECRET, depth: "standard", outputType: "searchResults" });
    answer({ json: { markdown: SECRET } });
    await h.client.fetch({ url: "https://x.test/SECRET", renderJs: true });
    expect(await recorded(h)).toEqual(["search-deep-answer", "search-standard", "fetch-js"].map((model) => ({ provider: "linkup", model, status: "complete", api_requests: 1 })));
  });

  it("parallel: each item it charged", async () => {
    const h = wrapped("parallel");
    answer({ json: { search_id: "1", session_id: "s", results: [], usage: [{ name: "sku_search", count: 1 }, { name: "sku_search_additional_results", count: 12 }] } });
    await h.client.search({ search_queries: [SECRET] } as never);
    expect(await recorded(h)).toEqual([["sku_search", 1], ["sku_search_additional_results", 12]].map(([model, units]) => ({ provider: "parallel", model, status: "complete", units })));
  });

  it("deepl: characters billed, of one text or several", async () => {
    const h = wrapped("deepl");
    const t = (n: number) => ({ detected_source_language: "EN", text: SECRET, billed_characters: n });
    answer({ json: { translations: [t(30)] } });
    expect((await h.client.translateText(SECRET, null, "de")).text).toBe(SECRET);
    answer({ json: { translations: [t(10), t(5)] } });
    await h.client.translateText([SECRET, SECRET], null, "de");
    expect(await recorded(h)).toEqual([30, 15].map((text_characters) => ({ provider: "deepl", model: "translate", status: "complete", text_characters })));
  });

  it("google-maps: requests and elements, not refused ones", async () => {
    const h = wrapped("google-maps");
    answer({ json: { status: "OK", results: [{ formatted_address: SECRET }] } });
    await h.client.geocode({ params: { address: SECRET, key: "k" } });
    await h.client.reverseGeocode({ params: { latlng: [1, 2], key: "k" } });
    const elements = [{ status: "OK" }, { status: "OK" }, { status: "OK" }];
    answer({ json: { status: "OK", rows: [{ elements }, { elements }] } });
    await h.client.distancematrix({ params: { origins: [SECRET, "b"], destinations: [SECRET, "b", "c"], key: "k" } });
    answer({ json: { status: "REQUEST_DENIED", results: [] } });
    await h.client.geocode({ params: { address: SECRET, key: "k" } });
    const geo = { provider: "google-maps", model: "geocoding", status: "complete", api_requests: 1 };
    expect(await recorded(h)).toEqual([geo, geo, { provider: "google-maps", model: "distance-matrix", status: "complete", matrix_elements: 6 }]);
  });
});

describe("vector databases", () => {
  it("pinecone: read units, however the index was opened, without its name", async () => {
    const h = wrapped("pinecone");
    answer({ json: { matches: [], namespace: "SECRET-customer", usage: { readUnits: 6 } } });
    const index = h.client.index({ host: base });
    await index.query({ vector: [1], topK: 1 });
    await index.namespace("SECRET-customer").query({ vector: [1], topK: 1 });
    answer({ json: { vectors: {}, namespace: "", usage: { readUnits: 1 } } });
    await index.fetch({ ids: [SECRET] });
    answer({ json: { result: { hits: [] }, usage: { read_units: 6, embed_total_tokens: 8, rerank_units: 1 } } });
    await index.searchRecords({ query: { topK: 1, inputs: { text: SECRET } } });
    answer({ json: { matches: [], namespace: "", usage: { readUnits: 1 } } });
    const row = { provider: "pinecone", model: "index", status: "complete" };
    expect(await recorded(h)).toEqual([{ ...row, read_units: 6 }, { ...row, read_units: 6 }, { ...row, read_units: 1 }, { ...row, read_units: 6, input_uncached_tokens: 8, rerank_units: 1 }]);
  });

  it("pinecone: hosted models", async () => {
    const h = wrapped("pinecone");
    answer({ json: { model: "multilingual-e5-large", vector_type: "dense", data: [], usage: { total_tokens: 11 } } });
    await h.client.inference.embed({ model: "multilingual-e5-large", inputs: [SECRET] });
    answer({ json: { model: "bge-reranker-v2-m3", data: [], usage: { rerank_units: 1 } } });
    await h.client.inference.rerank({ model: "bge-reranker-v2-m3", query: SECRET, documents: [SECRET] });
    expect(await recorded(h)).toEqual([{ provider: "pinecone", model: "multilingual-e5-large", status: "complete", input_uncached_tokens: 11 }, { provider: "pinecone", model: "bge-reranker-v2-m3", status: "complete", rerank_units: 1 }]);
  });

  it("turbopuffer: bytes of queries and writes, without the namespace", async () => {
    const h = wrapped("turbopuffer");
    const ns = h.client.namespace("SECRET-customer");
    answer({ json: { rows: [], performance: {}, billing: { billable_logical_bytes_queried: 256_000_000, billable_logical_bytes_returned: 3000 } } });
    await ns.query({ top_k: 1, rank_by: ["id", "asc"] });
    answer({ json: { rows_affected: 1, message: "ok", status: "OK", billing: { billable_logical_bytes_written: 2000 } } });
    await ns.write({ upsert_rows: [{ id: 1, text: SECRET }] });
    const row = { provider: "turbopuffer", model: "namespace", status: "complete" };
    expect(await recorded(h)).toEqual([{ ...row, bytes_queried: 256_000_000, bytes_returned: 3000 }, { ...row, bytes_written: 2000 }]);
  });
});

describe("text messages", () => {
  const to = "+441234567890";

  it("twilio: segments by calling code, never the number, also with a callback", async () => {
    const h = wrapped("twilio");
    const row = { provider: "twilio", model: "sms-44", status: "complete" };
    answer({ status: 201, json: { sid: "SM1", body: SECRET, to, num_segments: "3", status: "queued" } });
    const mail = { to, from: "+14155550101", body: SECRET };
    expect((await h.client.messages.create(mail)).sid).toBe("SM1");
    await new Promise<void>((done, fail) => void h.client.messages.create(mail, (e) => (e ? fail(e) : done())));
    // A callback that fails is called again by the client, which isn't a second message.
    let n = 0;
    await h.client.messages.create(mail, () => { if (!n++) throw new Error("app"); });
    expect(n).toBe(2);
    await h.client.messages.create({ ...mail, mediaUrl: ["https://x.test/SECRET"], to: "+1 (415) 555-0100" });
    await h.client.messages.create({ ...mail, to: `whatsapp:${to}` });
    // Through a Messaging Service the number of segments isn't known yet.
    answer({ status: 201, json: { sid: "SM1", num_segments: "0", status: "accepted" } });
    await h.client.messages.create({ to, messagingServiceSid: "MG1", body: SECRET });
    await h.client.calls.create({ to, from: "+14155550101", url: "https://x.test/SECRET" });
    const seen = await recorded(h);
    expect(h.requests.map((r) => r.body).join()).not.toMatch(/1234567890|4155550/);
    expect(seen).toEqual([
      { ...row, sms_segments: 3 }, { ...row, sms_segments: 3 }, { ...row, sms_segments: 3 }, { ...row, model: "mms-1", messages_sent: 1 }, { ...row, model: "whatsapp-44", messages_sent: 1 },
      { ...row, status: "unknown", reason: "no_usage_in_response" }, { ...row, model: "voice-44", status: "unknown", reason: "unsupported_endpoint" },
    ]);
  });

  it("telnyx: what it charged, else segments", async () => {
    const h = wrapped("telnyx");
    answer({ json: { data: { id: "1", parts: 2, cost: { amount: "0.0102", currency: "USD" } } } });
    await h.client.messages.send({ to, from: "+14155550101", text: SECRET });
    answer({ json: { data: { id: "1", parts: 2, cost: null } } });
    await h.client.messages.send({ to, from: "+14155550101", text: SECRET });
    expect(await recorded(h)).toEqual([charged("telnyx", "sms-44", "0.0102"), { provider: "telnyx", model: "sms-44", status: "complete", sms_segments: 2 }]);
    expect(h.requests.map((r) => r.body).join()).not.toMatch(/1234567890|4155550/);
  });

  it("brevo: text messages", async () => {
    const h = wrapped("brevo");
    answer({ status: 201, json: { reference: "r", messageId: 1, smsCount: 2, usedCredits: 1 } });
    await h.client.transactionalSms.sendTransacSms({ sender: "x", recipient: "441234567890", content: SECRET });
    expect(await recorded(h)).toEqual([{ provider: "brevo", model: "sms-44", status: "complete", sms_segments: 2 }]);
    expect(h.requests.map((r) => r.body).join()).not.toMatch(/1234567890/);
  });
});

describe("more email", () => {
  const emails = (provider: string, ...n: number[]) => n.map((emails_sent) => ({ provider, model: "email", status: "complete", emails_sent }));

  it("mailgun: each recipient, not tests", async () => {
    const h = wrapped("mailgun");
    const mail = { from: "a@x.test", subject: SECRET, text: SECRET };
    answer({ json: { id: "1", message: "Queued" } });
    await h.client.messages.create("x.test", { ...mail, to: ["b@x.test", "c@x.test"], cc: "d@x.test" });
    await h.client.messages.create("x.test", { ...mail, to: "b@x.test", "o:testmode": "yes" });
    expect(calls).toHaveLength(2);
    expect(await recorded(h)).toEqual(emails("mailgun", 3));
  });

  it("brevo: one email, versions of it, and not the sandbox", async () => {
    const h = wrapped("brevo");
    const mail = { sender: { email: "a@x.test" }, subject: SECRET, textContent: SECRET };
    answer({ status: 201, json: { messageId: "1" } });
    await h.client.transactionalEmails.sendTransacEmail({ ...mail, to: [{ email: "b@x.test" }], bcc: [{ email: "c@x.test" }] });
    await h.client.transactionalEmails.sendTransacEmail({ ...mail, messageVersions: [{ to: [{ email: "b@x.test" }] }, { to: [{ email: "c@x.test" }, { email: "d@x.test" }] }] });
    await h.client.transactionalEmails.sendTransacEmail({ ...mail, to: [{ email: "b@x.test" }], headers: { "X-Sib-Sandbox": "drop" } });
    expect(await recorded(h)).toEqual(emails("brevo", 2, 3));
  });

  it("mailersend: one email and a bulk", async () => {
    const h = wrapped("mailersend");
    const mail = (...to: string[]) => new EmailParams().setFrom(new Sender("a@x.test")).setTo(to.map((t) => new Recipient(t))).setSubject(SECRET).setText(SECRET);
    answer({ status: 202, json: {} });
    await h.client.email.send(mail("b@x.test", "c@x.test"));
    await h.client.email.sendBulk([mail("b@x.test"), mail("c@x.test"), mail("d@x.test")]);
    expect(await recorded(h)).toEqual(emails("mailersend", 2, 3));
  });

  it("aws-ses: both versions of the client, bulk with a refusal, and nothing else", async () => {
    const h = wrapped("aws-ses");
    const Content = { Simple: { Subject: { Data: SECRET }, Body: { Text: { Data: SECRET } } } };
    answer({ json: { MessageId: "1" } });
    await h.client.send(new SendEmailCommand({ FromEmailAddress: "a@x.test", Destination: { ToAddresses: ["b@x.test"], CcAddresses: ["c@x.test"] }, Content }));
    answer({ json: { BulkEmailEntryResults: [{ Status: "SUCCESS", MessageId: "1" }, { Status: "MESSAGE_REJECTED" }] } });
    await h.client.send(new SendBulkEmailCommand({ DefaultContent: { Template: { TemplateName: "t", TemplateData: "{}" } }, BulkEmailEntries: [{ Destination: { ToAddresses: ["b@x.test"] } }, { Destination: { ToAddresses: ["c@x.test"] } }] }));
    answer({ json: { SendingEnabled: true } });
    await h.client.send(new GetAccountCommand({}));
    const old = h.sdk.wrap("aws-ses", new SESClient({ region: "us-east-1", endpoint: base, credentials: { accessKeyId: "a", secretAccessKey: "b" }, maxAttempts: 1 }));
    answer({ type: "text/xml", bytes: Buffer.from("<SendEmailResponse><SendEmailResult><MessageId>1</MessageId></SendEmailResult></SendEmailResponse>") });
    await old.send(new SendEmailV1Command({ Source: "a@x.test", Destination: { ToAddresses: ["b@x.test"] }, Message: { Subject: { Data: SECRET }, Body: { Text: { Data: SECRET } } } }));
    expect(await recorded(h)).toEqual(emails("aws-ses", 2, 1, 1));
  });
});

describe("Amazon Web Services", () => {
  it("aws-textract: pages by kind, a job as a gap, its results not again", async () => {
    const h = wrapped("aws-textract");
    const Document = { Bytes: new Uint8Array([1]) };
    answer({ json: { DocumentMetadata: { Pages: 1 }, Blocks: [{ Text: SECRET }] } });
    await h.client.send(new DetectDocumentTextCommand({ Document }));
    await h.client.send(new AnalyzeDocumentCommand({ Document, FeatureTypes: ["TABLES", "FORMS"] }));
    await h.client.send(new GetDocumentAnalysisCommand({ JobId: "j" }));
    answer({ json: { JobId: "j" } });
    await h.client.send(new StartDocumentAnalysisCommand({ DocumentLocation: { S3Object: { Bucket: "SECRET", Name: SECRET } }, FeatureTypes: ["TABLES"] }));
    const row = { provider: "aws-textract", status: "complete", pages: 1 };
    expect(await recorded(h)).toEqual([{ ...row, model: "detect-text" }, { ...row, model: "analyze-forms-tables" }, { provider: "aws-textract", model: "analyze-tables", status: "unknown", reason: "unsupported_endpoint" }]);
  });

  it("aws-polly: characters, and nothing for a list of voices", async () => {
    const h = wrapped("aws-polly");
    answer({ type: "audio/mpeg", bytes: Buffer.from("SOUND"), headers: { "x-amzn-RequestCharacters": "14" } });
    const r = await h.client.send(new SynthesizeSpeechCommand({ Text: SECRET, OutputFormat: "mp3", VoiceId: "Joanna", Engine: "neural" }));
    expect(Buffer.from(await r.AudioStream!.transformToByteArray()).toString()).toBe("SOUND");
    answer({ json: { Voices: [] } });
    await h.client.send(new DescribeVoicesCommand({}));
    expect(await recorded(h)).toEqual([{ provider: "aws-polly", model: "neural", status: "complete", text_characters: 14 }]);
  });

  it("scrapingbee: credits from the header", async () => {
    const h = wrapped("scrapingbee");
    answer({ type: "text/html", bytes: Buffer.from(SECRET), headers: { "spb-cost": "25" } });
    const r = await h.client.htmlApi({ url: "https://x.test/SECRET", params: { premium_proxy: true } });
    expect(Buffer.from(r.data).toString()).toBe(SECRET);
    await h.client.googleSearch({ search: SECRET });
    expect(await recorded(h)).toEqual(["html-api", "google-search"].map((model) => ({ provider: "scrapingbee", model, status: "complete", api_credits: 25 })));
  });
});

it("counts nothing twice when an index, actor or namespace is opened again after wrapping twice", async () => {
  const h = harness();
  const { clients } = await import("./service-clients.js");
  const client = h.sdk.wrap("turbopuffer", h.sdk.wrap("turbopuffer", clients.turbopuffer()));
  answer({ json: { rows: [], performance: {}, billing: { billable_logical_bytes_queried: 1, billable_logical_bytes_returned: 1 } } });
  for (let i = 0; i < 2; i++) await client.namespace("n").query({ top_k: 1, rank_by: ["id", "asc"] });
  expect(await recorded(h)).toHaveLength(2);
});

describe("browserbase", () => {
  const session = (over: object = {}) => ({ id: "s1", createdAt: "2026-12-26T10:00:00.000Z", startedAt: "2026-12-26T10:00:00.000Z", updatedAt: "", expiresAt: "", projectId: SECRET, keepAlive: false, proxyBytes: 0, region: "us-east-1", status: "RUNNING", ...over });
  const over = { status: "COMPLETED", endedAt: "2026-12-26T10:01:30.000Z" };

  it("counts a session once, when its end is seen", async () => {
    const h = wrapped("browserbase");
    answer({ json: session() });
    await h.client.sessions.create({ browserSettings: { size: "large" } });
    await h.client.sessions.retrieve("s1");
    await h.client.sessions.update("s1", { status: "REQUEST_RELEASE" });
    expect(await recorded(h)).toEqual([]);
    answer({ json: session({ ...over, proxyBytes: 5_000 }) });
    expect((await h.client.sessions.retrieve("s1")).status).toBe("COMPLETED");
    await h.client.sessions.retrieve("s1");
    // Of another process.
    answer({ json: session({ ...over, id: "s2" }) });
    await h.client.sessions.retrieve("s2");
    expect(await recorded(h)).toEqual([{ provider: "browserbase", model: "session-large", status: "complete", browser_minutes: 1.5, proxy_bytes: 5_000 }]);
  });

  it("counts searches and fetches by what their price depends on, and shows agents as a gap", async () => {
    const h = wrapped("browserbase");
    answer({ json: { query: SECRET, requestId: "r", results: [] } });
    await h.client.search.web({ query: SECRET });
    await h.client.search.web({ query: SECRET, provider: "exa", mode: "deep" });
    answer({ json: { id: "f", content: SECRET, contentType: "text/html", encoding: "utf-8", headers: {}, statusCode: 200 } });
    await h.client.fetchAPI.create({ url: "https://x.test/SECRET", proxies: true });
    answer({ json: { runId: "r", status: "PENDING", task: SECRET, createdAt: "", updatedAt: "" } });
    await h.client.agents.runs.create({ task: SECRET });
    const one = (model: string) => ({ provider: "browserbase", model, status: "complete", api_requests: 1 });
    expect(await recorded(h)).toEqual([one("search"), one("search-exa-deep"), one("fetch-proxies"), { provider: "browserbase", model: "agent", status: "unknown", reason: "unsupported_endpoint" }]);
  });
});

it("mapbox: requests and elements, through every service made with the client", async () => {
  const h = wrapped("mapbox");
  answer({ json: { type: "FeatureCollection", features: [{ place_name: SECRET }] } });
  await geocoding(h.client).forwardGeocode({ query: SECRET }).send();
  await geocoding(h.client).forwardGeocode({ query: SECRET, mode: "mapbox.places-permanent" }).send();
  answer({ json: { code: "Ok", durations: [[0, 1, 2], [1, 0, 2]] } });
  await matrix(h.client).getMatrix({ points: [{ coordinates: [1, 2] }, { coordinates: [2, 2] }, { coordinates: [3, 2] }], sources: [0, 1], profile: "driving" }).send();
  answer({ json: [] });
  await tokens_(h.client).listTokens().send();
  expect(await recorded(h)).toEqual([
    { provider: "mapbox", model: "geocoding", status: "complete", api_requests: 1 }, { provider: "mapbox", model: "geocoding-permanent", status: "complete", api_requests: 1 },
    { provider: "mapbox", model: "matrix", status: "complete", matrix_elements: 6 },
  ]);
});

describe("x", () => {
  const post = (id: string) => ({ id, text: SECRET });
  const row = (used: object) => ({ provider: "x", model: "api-pay-per-use", status: "complete", ...used });
  const gap = { provider: "x", model: "api-pay-per-use", status: "unknown", reason: "unsupported_endpoint" };

  it("counts everything in an answer, once a day, and each page of a list", async () => {
    const h = wrapped("x");
    answer({ json: { data: [post("1"), post("2")], includes: { users: [{ id: "9", name: SECRET, username: "a" }], tweets: [post("3")] }, meta: { result_count: 2, next_token: "n" } } });
    const found = await h.client.v2.search(SECRET);
    answer({ json: { data: [post("2"), post("4")], includes: { users: [{ id: "9", name: SECRET, username: "a" }] }, meta: { result_count: 2 } } });
    await found.fetchNext();
    await h.client.readOnly.v2.singleTweet("4");
    answer({ json: { data: [{ id: "9" }, { id: "10" }], meta: { result_count: 2 } } });
    await h.client.v2.followers("7");
    answer({ json: { meta: { result_count: 0 } } });
    await h.client.v2.search(SECRET);
    // Media that came with a post is charged too, each once a day.
    answer({ json: { data: [post("5")], includes: { media: [{ media_key: "3_1", type: "photo" }, { media_key: "3_2", type: "photo" }] }, meta: { result_count: 1 } } });
    await h.client.v2.search(SECRET);
    answer({ json: { data: [post("6")], includes: { media: [{ media_key: "3_2", type: "photo" }] }, meta: { result_count: 1 } } });
    await h.client.v2.search(SECRET);
    expect(await recorded(h)).toEqual([row({ posts_read: 3, users_read: 1 }), row({ posts_read: 1 }), row({ follows_read: 2 }), row({ posts_read: 1, media_read: 2 }), row({ posts_read: 1 })]);
  });

  it("tells posts with a link from those without, and shows other actions as gaps", async () => {
    const h = wrapped("x");
    const made = (text: string) => answer({ json: { data: { id: "1", text } } });
    made(SECRET);
    await h.client.v2.tweet(SECRET);
    made(`${SECRET} https://t.co/a`);
    await h.client.v2.tweet(`${SECRET} https://x.test`);
    await h.client.v2.tweet(`${SECRET} example.com`);
    await h.client.v2.tweet(SECRET, { media: { media_ids: ["1"] } });
    answer({ json: { data: { liked: true } } });
    await h.client.v2.like("7", "1");
    answer({ json: {} });
    await h.client.v1.get("account/settings.json");
    expect(await recorded(h)).toEqual([row({ posts_created: 1 }), row({ posts_with_url_created: 1 }), row({ posts_with_url_created: 1 }), row({ posts_created: 1 }), gap]);
  });

  it("measures X's own package too", async () => {
    const h = harness();
    const client = h.sdk.wrap("x", new XClient({ accessToken: "b", bearerToken: "b", baseUrl: base, retry: false }));
    answer({ json: { data: [post("1")], includes: { users: [{ id: "9" }] }, meta: { result_count: 1 } } });
    await client.posts.searchRecent(SECRET);
    await client.posts.searchRecent(SECRET);
    answer({ json: { data: { id: "1", text: SECRET } } });
    await client.posts.create({ text: SECRET });
    answer({ json: { data: { id: "5", name: SECRET } } });
    await client.lists.getById("5");
    expect(await recorded(h)).toEqual([row({ posts_read: 1, users_read: 1 }), row({ posts_created: 1 }), gap]);
  });
});
