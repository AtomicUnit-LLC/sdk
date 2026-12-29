import { crc32 } from "node:zlib";
import { ConverseCommand, ConverseStreamCommand, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { GoogleGenAI } from "@google/genai";
import { CohereClient } from "cohere-ai";
import { describe, expect, it } from "vitest";
import { SERVICE_NAMES } from "../src/adapters/services.js";
import { answer, answers, base, call, calls, clients, read, recorded, SECRET, wrapped } from "./service-clients.js";
import { harness } from "./support.js";

it("covers a client for every service it offers", () => {
  expect(Object.keys(clients).sort()).toEqual([...SERVICE_NAMES].sort());
});

describe("google", () => {
  const usage = {
    promptTokenCount: 1000, cachedContentTokenCount: 300, toolUsePromptTokenCount: 50, candidatesTokenCount: 200, thoughtsTokenCount: 80, totalTokenCount: 1330,
    promptTokensDetails: [{ modality: "TEXT", tokenCount: 900 }, { modality: "AUDIO", tokenCount: 100 }], candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 200 }],
  };
  const body = (over: object = {}) => ({ modelVersion: "gemini-3-pro", candidates: [{ content: { role: "model", parts: [{ text: SECRET }] }, finishReason: "STOP" }], usageMetadata: usage, ...over });
  const full = { provider: "google", model: "gemini-3-pro", status: "complete", input_uncached_tokens: 650, input_cache_read_tokens: 300, input_audio_tokens: 100, output_tokens: 280 };

  it("splits cached, audio, tool and thinking tokens", async () => {
    answer({ json: body() });
    const h = wrapped("google");
    const r = await h.client.models.generateContent({ model: "gemini-3-pro", contents: SECRET });
    expect(r.text).toBe(SECRET);
    expect(await recorded(h)).toEqual([full]);
  });

  it("counts each request of automatic function calling, once", async () => {
    let n = 0;
    answers(() => ({ json: n++ ? body() : body({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "f", args: {} } }] }, finishReason: "STOP" }] }) }));
    const h = wrapped("google");
    const tool = { tool: async () => ({ functionDeclarations: [{ name: "f" }] }), callTool: async () => [{ functionResponse: { name: "f", response: { output: SECRET } } }] };
    await h.client.models.generateContent({ model: "gemini-3-pro", contents: SECRET, config: { tools: [tool as never] } });
    expect(calls).toHaveLength(2);
    expect(await recorded(h)).toEqual([full, full]);
  });

  it("reads the totals at the end of a stream, and says so when the app stops early", async () => {
    const early = body({ candidates: [{ content: { parts: [{ text: "a" }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 1 } });
    answer({ sse: [early, body()] });
    const h = wrapped("google");
    expect(await read(await h.client.models.generateContentStream({ model: "gemini-3-pro", contents: SECRET }))).toHaveLength(2);
    for await (const _ of await h.client.models.generateContentStream({ model: "gemini-3-pro", contents: SECRET })) break;
    expect(await recorded(h)).toEqual([full, { provider: "google", model: "gemini-3-pro", status: "unknown", reason: "stream_interrupted" }]);
  });

  it("counts chats, generated pictures and searches", async () => {
    answer({ json: body({ candidates: [{ content: { role: "model", parts: [{ text: "x" }] }, finishReason: "STOP", groundingMetadata: { webSearchQueries: [SECRET, "b"] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1300, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } }) });
    const h = wrapped("google");
    await h.client.chats.create({ model: "gemini-3-pro" }).sendMessage({ message: SECRET });
    expect(await recorded(h)).toEqual([{ provider: "google", model: "gemini-3-pro", status: "complete", input_uncached_tokens: 10, output_tokens: 10, output_image_tokens: 1290, search_queries: 2 }]);
  });

  it("counts searches as Google charges them: different ones, and one for a prompt with an older model", async () => {
    const searched = (modelVersion: string) => ({ json: body({ modelVersion, candidates: [{ content: { role: "model", parts: [{ text: "x" }] }, finishReason: "STOP", groundingMetadata: { webSearchQueries: [SECRET, "b", SECRET, "", " "] } }] }) });
    const h = wrapped("google");
    for (const model of ["gemini-3.5-flash-lite", "gemini-2.5-flash"]) {
      answer(searched(model));
      await h.client.models.generateContent({ model, contents: SECRET });
    }
    expect(await recorded(h)).toMatchObject([{ model: "gemini-3.5-flash-lite", search_queries: 2 }, { model: "gemini-2.5-flash", search_queries: 1 }]);
  });

  it("calls Vertex AI by its own name and drops the project from the model", async () => {
    answer({ json: body({ modelVersion: undefined }) });
    const h = harness();
    const client = h.sdk.wrap("google", new GoogleGenAI({ vertexai: true, project: "p-123456789012", location: "us-central1", googleAuthOptions: { authClient: { getRequestHeaders: async () => new Headers() } as never }, httpOptions: { baseUrl: base } }));
    await client.models.generateContent({ model: "projects/p-123456789012/locations/us-central1/publishers/google/models/gemini-3-pro", contents: SECRET });
    expect(await recorded(h)).toEqual([{ ...full, provider: "google-vertex" }]);
  });
});

describe("groq", () => {
  const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } };
  const body = (over: object = {}) => ({ id: "1", object: "chat.completion", model: "openai/gpt-oss-120b", choices: [{ index: 0, message: { role: "assistant", content: SECRET } }], usage, ...over });
  const full = { provider: "groq", model: "openai/gpt-oss-120b", status: "complete", input_uncached_tokens: 60, input_cache_read_tokens: 40, output_tokens: 20 };
  const ask = { model: "openai/gpt-oss-120b", messages: [{ role: "user" as const, content: SECRET }] };

  it("reads answers, streams and withResponse()", async () => {
    const h = wrapped("groq");
    answer({ json: body() });
    expect((await h.client.chat.completions.create(ask)).choices[0]!.message.content).toBe(SECRET);
    expect((await h.client.chat.completions.create(ask).withResponse()).data.model).toBe(ask.model);
    answer({ sse: [{ model: ask.model, choices: [{ delta: { content: "a" } }] }, { model: ask.model, choices: [], x_groq: { id: "r", usage } }, "[DONE]"] });
    expect(await read(await h.client.chat.completions.create({ ...ask, stream: true }))).toHaveLength(2);
    expect(await recorded(h)).toEqual([full, full, full]);
  });

  it("splits a compound system over the models it used", async () => {
    const h = wrapped("groq");
    answer({ json: body({ model: "groq/compound", usage_breakdown: { models: [{ model: "a", usage: { prompt_tokens: 5, completion_tokens: 1 } }, { model: "b", usage: { prompt_tokens: 7, completion_tokens: 2 } }] } }) });
    await h.client.chat.completions.create(ask);
    expect(await recorded(h)).toEqual([
      { provider: "groq", model: "a", status: "complete", input_uncached_tokens: 5, output_tokens: 1 }, { provider: "groq", model: "b", status: "complete", input_uncached_tokens: 7, output_tokens: 2 },
    ]);
  });

  it("shows speech as a gap", async () => {
    const h = wrapped("groq");
    answer({ json: { text: SECRET } });
    await h.client.audio.transcriptions.create({ model: "whisper-large-v3", url: "https://x.test/SECRET" });
    expect(await recorded(h)).toEqual([{ provider: "groq", model: "whisper-large-v3", status: "unknown", reason: "unsupported_endpoint" }]);
  });
});

describe("mistral", () => {
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 30 } };
  const choice = { index: 0, finish_reason: "stop", message: { role: "assistant", content: SECRET } };
  const full = { provider: "mistral", model: "mistral-large-2512", status: "complete", input_uncached_tokens: 70, input_cache_read_tokens: 30, output_tokens: 20 };
  const ask = { model: "mistral-large-latest", messages: [{ role: "user" as const, content: SECRET }] };

  it("reads chat answers and streams", async () => {
    const h = wrapped("mistral");
    answer({ json: { id: "1", object: "chat.completion", created: 1, model: "mistral-large-2512", choices: [choice], usage } });
    await h.client.chat.complete(ask);
    answer({ sse: [{ id: "1", model: "mistral-large-2512", choices: [{ index: 0, delta: { content: "a" }, finish_reason: null }] }, { id: "1", model: "mistral-large-2512", choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop" }], usage }, "[DONE]"] });
    expect(await read(await h.client.chat.stream(ask))).toHaveLength(2);
    expect(await recorded(h)).toEqual([full, full]);
  });

  it("counts embeddings and pages", async () => {
    const h = wrapped("mistral");
    answer({ json: { id: "1", object: "list", model: "mistral-embed", data: [], usage: { prompt_tokens: 9, completion_tokens: 0, total_tokens: 9 } } });
    await h.client.embeddings.create({ model: "mistral-embed", inputs: [SECRET] });
    answer({ json: { pages: [], model: "mistral-ocr-2512", usage_info: { pages_processed: 3 } } });
    await h.client.ocr.process({ model: "mistral-ocr-latest", document: { type: "document_url", documentUrl: "https://x.test/SECRET" } });
    expect(await recorded(h)).toEqual([{ provider: "mistral", model: "mistral-embed", status: "complete", input_uncached_tokens: 9 }, { provider: "mistral", model: "mistral-ocr-2512", status: "complete", pages: 3 }]);
  });
});

describe("cohere", () => {
  const usage = { billed_units: { input_tokens: 12, output_tokens: 4 }, tokens: { input_tokens: 70, output_tokens: 4 } };
  const full = { provider: "cohere", model: "command-a", status: "complete", input_uncached_tokens: 12, output_tokens: 4 };

  it("reads what is billed, in both versions of the client", async () => {
    const ask = { model: "command-a", messages: [{ role: "user" as const, content: SECRET }] };
    const v2 = { id: "1", finish_reason: "COMPLETE", message: { role: "assistant", content: [{ type: "text", text: SECRET }] }, usage };
    const h = wrapped("cohere");
    answer({ json: v2 });
    await h.client.chat(ask);
    await h.client.chat(ask).withRawResponse();
    answer({ sse: [{ type: "message-start", id: "1" }, { type: "message-end", delta: { finish_reason: "COMPLETE", usage } }] });
    expect(await read(await h.client.chatStream(ask))).toHaveLength(2);
    expect(await recorded(h)).toEqual([full, full, full]);

    const one = harness();
    const old = one.sdk.wrap("cohere", new CohereClient({ token: "k", environment: base }));
    answer({ json: { text: SECRET, generation_id: "1", meta: { billed_units: { input_tokens: 12, output_tokens: 4 } } } });
    await old.chat({ model: "command-a", message: SECRET });
    answer({ json: v2 });
    await old.v2.chat(ask);
    expect(await recorded(one)).toEqual([full, full]);
  });

  it("counts searches of rerank", async () => {
    const h = wrapped("cohere");
    answer({ json: { id: "1", results: [], meta: { billed_units: { search_units: 1 } } } });
    await h.client.rerank({ model: "rerank-v4.0-pro", query: SECRET, documents: [SECRET] });
    expect(await recorded(h)).toEqual([{ provider: "cohere", model: "rerank-v4.0-pro", status: "complete", search_units: 1 }]);
  });
});

describe("aws-bedrock", () => {
  /** AWS's own format for streams. */
  const message = (type: string, data: unknown): Buffer => {
    const header = (name: string, value: string) => Buffer.concat([Buffer.from([name.length]), Buffer.from(name), Buffer.from([7, 0, value.length]), Buffer.from(value)]);
    const headers = Buffer.concat([header(":event-type", type), header(":content-type", "application/json"), header(":message-type", "event")]);
    const payload = Buffer.from(JSON.stringify(data));
    const prelude = Buffer.alloc(8);
    prelude.writeUInt32BE(16 + headers.length + payload.length, 0);
    prelude.writeUInt32BE(headers.length, 4);
    const int = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
    const start = Buffer.concat([prelude, int(crc32(prelude)), headers, payload]);
    return Buffer.concat([start, int(crc32(start))]);
  };
  const usage = { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 40, cacheWriteInputTokens: 10, totalTokens: 170 };
  const modelId = "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-5-5";
  const messages = [{ role: "user" as const, content: [{ text: SECRET }] }];
  const full = { provider: "aws-bedrock", model: "us.anthropic.claude-sonnet-5-5", status: "complete", input_uncached_tokens: 100, input_cache_read_tokens: 40, input_cache_write_unspecified_tokens: 10, output_tokens: 20 };

  it("reads Converse and its stream, without the account number", async () => {
    const h = wrapped("aws-bedrock");
    answer({ json: { output: { message: { role: "assistant", content: [{ text: SECRET }] } }, stopReason: "end_turn", usage, metrics: { latencyMs: 1 } } });
    expect((await h.client.send(new ConverseCommand({ modelId, messages }))).output?.message?.content?.[0]?.text).toBe(SECRET);
    answer({ type: "application/vnd.amazon.eventstream", bytes: Buffer.concat([message("messageStart", { role: "assistant" }), message("contentBlockDelta", { contentBlockIndex: 0, delta: { text: SECRET } }), message("messageStop", { stopReason: "end_turn" }), message("metadata", { usage, metrics: { latencyMs: 1 } })]) });
    expect(await read((await h.client.send(new ConverseStreamCommand({ modelId, messages }))).stream!)).toHaveLength(4);
    expect(await recorded(h)).toEqual([full, full]);
  });

  it("shows InvokeModel as a gap", async () => {
    const h = wrapped("aws-bedrock");
    answer({ json: { text: SECRET } });
    await h.client.send(new InvokeModelCommand({ modelId: "amazon.nova-pro-v1:0", body: "{}" }));
    expect(await recorded(h)).toEqual([{ provider: "aws-bedrock", model: "amazon.nova-pro-v1:0", status: "unknown", reason: "unsupported_endpoint" }]);
  });
});

describe("search and scraping", () => {
  it("tavily: credits, when the call asked for them", async () => {
    const h = wrapped("tavily");
    const body = { query: SECRET, results: [], images: [], response_time: 1, request_id: "1" };
    answer({ json: { ...body, usage: { credits: 2 } } });
    await h.client.search(SECRET, { searchDepth: "advanced", includeUsage: true });
    answer({ json: body });
    await h.client.search(SECRET);
    expect(await recorded(h)).toEqual([{ provider: "tavily", model: "search-advanced", status: "complete", api_credits: 2 }, { provider: "tavily", model: "search-basic", status: "unknown", reason: "usage_not_requested" }]);
  });

  it("exa: what each call cost", async () => {
    const h = wrapped("exa");
    answer({ json: { results: [], requestId: "1", costDollars: { total: 0.007 } } });
    await h.client.search(SECRET);
    await h.client.searchAndContents(SECRET);
    answer({ sse: [{ choices: [{ delta: { content: "a" } }] }, { citations: [], costDollars: { total: 0.005 } }] });
    await read(h.client.streamAnswer(SECRET));
    expect(await recorded(h)).toEqual([["search", "0.007"], ["search", "0.007"], ["answer", "0.005"]].map(([model, cost]) => ({ provider: "exa", model, cost, currency: "USD" })));
  });

  it("firecrawl: credits of a page and a finished crawl", async () => {
    const h = wrapped("firecrawl");
    answer({ json: { success: true, data: { markdown: SECRET, metadata: { creditsUsed: 1 } } } });
    await h.client.scrape("https://x.test/SECRET");
    answers((path) => ({ json: /crawl\/j1/.test(path) ? { success: true, status: "completed", total: 2, completed: 2, creditsUsed: 5, data: [] } : { success: true, id: "j1", url: "u" } }));
    await h.client.crawl("https://x.test/SECRET");
    expect(await recorded(h)).toEqual([{ provider: "firecrawl", model: "scrape", status: "complete", api_credits: 1 }, { provider: "firecrawl", model: "crawl", status: "complete", api_credits: 5 }]);
  });
});

describe("email", () => {
  const emails = (provider: string, ...n: number[]) => n.map((emails_sent) => ({ provider, model: "email", status: "complete", emails_sent }));

  it("resend: each recipient, not the refused ones", async () => {
    const h = wrapped("resend");
    const mail = { from: "a@x.test", subject: SECRET, html: SECRET };
    answer({ json: { id: "1" } });
    await h.client.emails.send({ ...mail, to: ["b@x.test", "c@x.test"], cc: '"Doe, Jane" <d@x.test>' });
    answer({ json: { data: [{ id: "1" }, { id: "2" }] } });
    await h.client.batch.send([{ ...mail, to: "b@x.test" }, { ...mail, to: ["c@x.test"] }]);
    answer({ status: 422, json: { name: "validation_error", message: "no", statusCode: 422 } });
    expect((await h.client.emails.send({ ...mail, to: "b@x.test" })).error).toBeTruthy();
    expect(await recorded(h)).toEqual(emails("resend", 3, 2));
  });

  it("postmark: one email, a batch with a refusal, and a callback", async () => {
    const h = wrapped("postmark");
    const mail = { From: "a@x.test", To: "b@x.test, c@x.test", Subject: SECRET, TextBody: SECRET };
    const ok = { ErrorCode: 0, Message: "OK", MessageID: "1", SubmittedAt: "x", To: "b@x.test" };
    answer({ json: ok });
    await h.client.sendEmail(mail);
    await new Promise<void>((done, fail) => void h.client.sendEmail(mail, (e) => (e ? fail(e) : done())));
    answer({ json: [ok, { ErrorCode: 406, Message: "inactive" }] });
    await h.client.sendEmailBatch([{ ...mail, To: "b@x.test" }, mail]);
    expect(await recorded(h)).toEqual(emails("postmark", 2, 2, 1));
  });

  it("sendgrid: one email, several, and a list, each once", async () => {
    const h = wrapped("sendgrid");
    const mail = { from: "a@x.test", subject: SECRET, text: SECRET };
    answer({ status: 202, json: {} });
    await h.client.send({ ...mail, to: ["b@x.test", "c@x.test"], bcc: "d@x.test" });
    await h.client.sendMultiple({ ...mail, to: ["b@x.test", "c@x.test"] });
    await h.client.send([{ ...mail, to: "b@x.test" }, { ...mail, to: "c@x.test" }]);
    await h.client.send({ ...mail, to: "b@x.test", mailSettings: { sandboxMode: { enable: true } } });
    expect(calls).toHaveLength(5);
    expect(await recorded(h)).toEqual(emails("sendgrid", 3, 2, 1, 1));
  });
});

describe("speech", () => {
  it("deepgram: seconds, for each channel charged", async () => {
    const h = wrapped("deepgram");
    answer({ json: { metadata: { duration: 12.5, channels: 2, request_id: "1" }, results: { channels: [] } } });
    await h.client.listen.v1.media.transcribeUrl({ url: "https://x.test/SECRET", model: "nova-3" } as never);
    await h.client.listen.v1.media.transcribeFile(Buffer.from(SECRET), { model: "nova-3", multichannel: true } as never);
    const one = { provider: "deepgram", model: "nova-3", status: "complete", audio_seconds: 12.5 };
    expect(await recorded(h)).toEqual([one, { ...one, audio_seconds: 25 }]);
  });

  it("assemblyai: a finished transcript, once", async () => {
    const h = wrapped("assemblyai");
    let n = 0;
    answers(() => ({ json: n++ < 2 ? { id: "1", status: "processing" } : { id: "1", status: "completed", text: SECRET, audio_duration: 61, speech_model: "universal" } }));
    await h.client.transcripts.transcribe({ audio: "https://x.test/SECRET" }, { pollingInterval: 5 });
    expect(await recorded(h)).toEqual([{ provider: "assemblyai", model: "universal", status: "complete", audio_seconds: 61 }]);
  });

  it("elevenlabs: characters of the text", async () => {
    const h = wrapped("elevenlabs");
    answer({ type: "audio/mpeg", bytes: Buffer.from("SOUND") });
    const audio = await h.client.textToSpeech.convert("v1", { text: "SECRET 👋", modelId: "eleven_v3" });
    expect(Buffer.concat((await read(audio as unknown as AsyncIterable<unknown>)) as Uint8Array[]).toString()).toBe("SOUND");
    expect(await recorded(h)).toEqual([{ provider: "elevenlabs", model: "eleven_v3", status: "complete", text_characters: 8 }]);
  });
});

describe.each(SERVICE_NAMES)("%s", (name) => {
  const run = (c: unknown) => (call[name] as (c: unknown) => PromiseLike<unknown>)(c);
  const outcome = async (c: unknown) => {
    try {
      return { value: JSON.stringify(await run(c)) };
    } catch (e) {
      return { type: (e as Error).constructor.name, message: (e as Error).message };
    }
  };

  it("gives the app the same failure and records none of it", async () => {
    answer({ status: 401, json: { message: "no", error: { message: "no" }, name: "invalid", statusCode: 401 } });
    const h = wrapped(name);
    expect(await outcome(h.client)).toEqual(await outcome(clients[name]()));
    expect(await recorded(h)).toEqual([]);
  });

  it("leaves a failure the app forgot about as it was: once, unhandled", async () => {
    answer({ status: 401, json: { message: "no", name: "invalid", statusCode: 401 } });
    const seen: unknown[] = [];
    const listeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", (e) => seen.push(e));
    const count = async (c: unknown) => {
      seen.length = 0;
      void run(c);
      // Some answer with an error instead of failing, so waiting has an end. Then a moment more, for a second failure.
      for (let i = 0; i < 25 && !seen.length; i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 50));
      return seen.length;
    };
    try {
      expect(await count(wrapped(name).client)).toBe(await count(clients[name]()));
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const l of listeners) process.on("unhandledRejection", l);
    }
  });

  it("says when a client isn't one it knows, and changes nothing", () => {
    const h = harness();
    const other = { hello: () => 1 };
    expect(h.sdk.wrap(name, other)).toBe(other);
    expect(h.problems.map((p) => p.code)).toEqual(["adapter_unsupported"]);
  });

  it("records a call of a copy made with withOptions() as one of the client itself", async () => {
    answer({ json: {} });
    const [plain, copied] = [wrapped(name), wrapped(name)];
    const client = copied.client as { withOptions?: (o: object) => object };
    if (typeof client.withOptions !== "function") return;
    await outcome(plain.client);
    await outcome(client.withOptions({ timeout: 5_000 }));
    const expected = await recorded(plain);
    expect(expected).toHaveLength(1);
    expect(await recorded(copied)).toEqual(expected);
  });

  it("records once when wrapped twice", async () => {
    const h = wrapped(name);
    expect(h.sdk.wrap(name, h.client as object)).toBe(h.client);
    expect(h.problems).toEqual([]);
  });
});

it("doesn't know a service that isn't in the list", () => {
  const h = harness();
  h.sdk.wrap("toString" as never, {});
  expect(h.problems.map((p) => p.code)).toEqual(["adapter_unsupported"]);
});

it("uses the customer and feature of the moment a call began", async () => {
  answer({ json: { results: [], requestId: "1", costDollars: { total: 0.007 } } });
  const h = wrapped("exa");
  await h.sdk.withContext({ accountId: "cus_1", featureId: "search" }, () => h.client.search("x"));
  await recorded(h);
  expect(h.events[0]).toMatchObject({ account_id: "cus_1", feature_id: "search", event_type: "cost" });
});
