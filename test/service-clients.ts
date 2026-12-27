import { readFileSync } from "node:fs";
import { Agent, createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { DeepgramClient } from "@deepgram/sdk";
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { GoogleGenAI } from "@google/genai";
import Firecrawl from "@mendable/firecrawl-js";
import { Mistral } from "@mistralai/mistralai";
import sendgridMail from "@sendgrid/mail";
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { DetectDocumentTextCommand, TextractClient } from "@aws-sdk/client-textract";
import Cartesia from "@cartesia/cartesia-js";
import Cerebras from "@cerebras/cerebras_cloud_sdk";
import Browserbase from "@browserbasehq/sdk";
import { BrevoClient } from "@getbrevo/brevo";
import { Client as GoogleMaps } from "@googlemaps/google-maps-services-js";
import mapboxClient from "@mapbox/mapbox-sdk";
import geocoding from "@mapbox/mapbox-sdk/services/geocoding";
import { OpenRouter } from "@openrouter/sdk";
import Perplexity from "@perplexity-ai/perplexity_ai";
import { Pinecone } from "@pinecone-database/pinecone";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { tavily } from "@tavily/core";
import Turbopuffer from "@turbopuffer/turbopuffer";
import { ApifyClient } from "apify-client";
import { AssemblyAI } from "assemblyai";
import { CohereClientV2 } from "cohere-ai";
import Exa from "exa-js";
import type { AxiosStatic } from "axios";
import { DeepLClient } from "deepl-node";
import Groq from "groq-sdk";
import { LinkupClient } from "linkup-sdk";
import Mailgun from "mailgun.js";
import { EmailParams, MailerSend, Recipient, Sender } from "mailersend";
import OpenAI from "openai";
import Parallel from "parallel-web";
import { ServerClient } from "postmark";
import Replicate from "replicate";
import { Resend } from "resend";
import { ScrapingBeeClient } from "scrapingbee";
import Telnyx from "telnyx";
import Together from "together-ai";
import twilio from "twilio";
import { TwitterApi } from "twitter-api-v2";
import { VoyageAIClient } from "voyageai";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { accepts } from "./rules.js";
import { harness, metrics, type Harness } from "./support.js";

/** The real packages, talking to a server on this computer that answers like the service. */

const serviceList = JSON.parse(readFileSync(new URL("../guide/services.json", import.meta.url), "utf8")) as { services: { id: string; wrap?: { metrics: string[] } }[] };

export type Reply = { status?: number; json?: unknown; sse?: unknown[]; bytes?: Uint8Array; type?: string; headers?: Record<string, string>; hang?: boolean; cut?: boolean };
let server: Server;
export let base: string;
let reply: (path: string, body: string) => Reply;
export let calls: string[];

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      calls.push(req.url!);
      const r = reply(req.url!, Buffer.concat(parts).toString("utf8"));
      if (r.hang) return;
      if (r.sse) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const e of r.sse) res.write(`data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`);
        return void (r.cut ? setTimeout(() => res.destroy(), 30) : res.end());
      }
      res.writeHead(r.status ?? 200, { "content-type": r.type ?? "application/json", ...r.headers });
      res.end(r.bytes ?? JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  calls = [];
  reply = () => ({ status: 500 });
});

export const SECRET = "SECRET";
export const answer = (r: Reply) => void (reply = () => r);
export const answers = (by: typeof reply) => void (reply = by);
const sendgrid = () => {
  const { MailService } = sendgridMail as unknown as { MailService: new () => typeof sendgridMail };
  const mail = new MailService();
  mail.setApiKey("SG.x");
  (mail as unknown as { client: { setDefaultRequest(k: string, v: string): void } }).client.setDefaultRequest("baseUrl", `${base}/`);
  return mail;
};
/** Some packages only know their service's own address. They load axios with require(), which is another copy than an import gives. */
const axios = createRequire(import.meta.url)("axios") as AxiosStatic;
const here = (url: string) => `${base}${new URL(url).pathname}`;
axios.interceptors.request.use((c) => (c.url?.startsWith("https://app.scrapingbee.com/") ? { ...c, url: here(c.url) } : c));
const maps = () => {
  const axiosInstance = axios.create();
  axiosInstance.interceptors.request.use((c) => ({ ...c, url: here(c.url!) }));
  return new GoogleMaps({ axiosInstance: axiosInstance as never });
};
const texts = () => {
  const client = twilio("ACx", "x");
  const http = client.httpClient as unknown as { axios: typeof axios };
  http.axios.interceptors.request.use((c) => ({ ...c, url: here(c.url!) }));
  return client;
};
const mailersend = () => {
  const client = new MailerSend({ apiKey: "k" });
  (client.email as unknown as { baseUrl: string }).baseUrl = base;
  return client;
};
const aws = () => ({ region: "us-east-1", endpoint: base, credentials: { accessKeyId: "a", secretAccessKey: "b" }, maxAttempts: 1, requestHandler: new NodeHttpHandler() });
/** It only knows X's own address, and always asks for https, which the agent overrules. */
const twitter = () => {
  const client = new TwitterApi("bearer", { httpAgent: new Agent() as never });
  const maker = (client as unknown as { _requestMaker: { getHttpRequestArgs(p: { url: string }): { url: URL } } })._requestMaker;
  const args = maker.getHttpRequestArgs.bind(maker);
  maker.getHttpRequestArgs = (p) => { const a = args(p); return { ...a, url: new URL(`${a.url.pathname}${a.url.search}`, base) }; };
  return client;
};
const viaOpenAI = () => new OpenAI({ apiKey: "k", baseURL: base, maxRetries: 0 });

export const clients = {
  google: () => new GoogleGenAI({ apiKey: "k", httpOptions: { baseUrl: base } }),
  groq: () => new Groq({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  mistral: () => new Mistral({ apiKey: "k", serverURL: base }),
  cohere: () => new CohereClientV2({ token: "k", environment: base, maxRetries: 0 }),
  "aws-bedrock": () => new BedrockRuntimeClient({ region: "us-east-1", endpoint: base, credentials: { accessKeyId: "a", secretAccessKey: "b" }, maxAttempts: 1, requestHandler: new NodeHttpHandler() }),
  tavily: () => tavily({ apiKey: "tvly-k", apiBaseURL: base }),
  exa: () => new Exa("k", base),
  firecrawl: () => new Firecrawl({ apiKey: "fc-k", apiUrl: base, maxRetries: 1 }),
  resend: () => new Resend("re_k", { baseUrl: base }),
  postmark: () => new ServerClient("k", { useHttps: false, requestHost: base.slice(7) } as never),
  sendgrid,
  deepgram: () => new DeepgramClient({ apiKey: "k", baseUrl: base, environment: { base, production: base, agent: base } as never, maxRetries: 0 }),
  assemblyai: () => new AssemblyAI({ apiKey: "k", baseUrl: base }),
  elevenlabs: () => new ElevenLabsClient({ apiKey: "k", environment: base, maxRetries: 0 } as never),
  openrouter: () => new OpenRouter({ apiKey: "k", serverURL: base, retryConfig: { strategy: "none" } }),
  together: () => new Together({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  fireworks: viaOpenAI,
  deepseek: viaOpenAI,
  xai: viaOpenAI,
  perplexity: () => new Perplexity({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  cerebras: () => new Cerebras({ apiKey: "k", baseURL: base, maxRetries: 0, warmTCPConnection: false }),
  voyage: () => new VoyageAIClient({ apiKey: "k", environment: base, maxRetries: 0 }),
  cartesia: () => new Cartesia({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  replicate: () => new Replicate({ auth: "k", baseUrl: base }),
  apify: () => new ApifyClient({ token: "k", baseUrl: base, maxRetries: 0 }),
  linkup: () => new LinkupClient({ apiKey: "k", baseUrl: base }),
  parallel: () => new Parallel({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  scrapingbee: () => new ScrapingBeeClient("k"),
  deepl: () => new DeepLClient("k", { serverUrl: base, maxRetries: 0 }),
  "google-maps": maps,
  browserbase: () => new Browserbase({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  mapbox: () => mapboxClient({ accessToken: `pk.${btoa(JSON.stringify({ u: "me" }))}.x`, origin: base }),
  x: twitter,
  pinecone: () => new Pinecone({ apiKey: "k", controllerHostUrl: base, maxRetries: 0 }),
  turbopuffer: () => new Turbopuffer({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  twilio: texts,
  telnyx: () => new Telnyx({ apiKey: "k", baseURL: base, maxRetries: 0 }),
  mailgun: (): ReturnType<Mailgun["client"]> => new Mailgun(FormData).client({ username: "api", key: "k", url: base }),
  brevo: () => new BrevoClient({ apiKey: "k", environment: base, maxRetries: 0 }),
  mailersend,
  "aws-ses": () => new SESv2Client(aws()),
  "aws-textract": () => new TextractClient(aws()),
  "aws-polly": () => new PollyClient(aws()),
};

export const wrapped = <K extends keyof typeof clients>(name: K): Harness & { client: ReturnType<(typeof clients)[K]> } => {
  const h = harness();
  return { ...h, client: h.sdk.wrap(name, clients[name]() as object) as ReturnType<(typeof clients)[K]> };
};
/** What was recorded, after checking that nothing of the request or answer went along. */
export async function recorded(h: Harness) {
  await h.sdk.flush();
  expect(h.requests.map((r) => r.body).join()).not.toMatch(/SECRET|@x\.test|123456789012/);
  expect(h.problems).toEqual([]);
  // An event the format doesn't allow is refused, and a refused cost is lost.
  for (const e of h.events) expect(accepts(e), JSON.stringify(e)).toEqual([]);
  // What the docs say is counted is what is sent.
  for (const e of h.events) {
    if (e.event_type !== "usage") continue;
    const listed = serviceList.services.find((x) => x.id === e.provider)?.wrap;
    for (const u of e.usage) expect(listed?.metrics, `${e.provider} in services.json`).toContain(u.metric);
  }
  return h.events.map((e) => {
    if (e.event_type === "cost") return { provider: e.provider, model: e.model_id, cost: e.amount, currency: e.currency };
    if (e.event_type !== "usage") return e;
    return { provider: e.provider, model: e.model_id, status: e.usage_status, ...(e.usage_status_reason ? { reason: e.usage_status_reason } : {}), ...metrics(e) };
  });
}
export const read = async (stream: AsyncIterable<unknown>) => {
  const all: unknown[] = [];
  for await (const e of stream) all.push(e);
  return all;
};

/** One ordinary call for each service. */
export const call: { [K in keyof typeof clients]: (c: ReturnType<(typeof clients)[K]>) => PromiseLike<unknown> } = {
  google: (c) => c.models.generateContent({ model: "m", contents: "x" }),
  groq: (c) => c.chat.completions.create({ model: "m", messages: [] }),
  mistral: (c) => c.chat.complete({ model: "m", messages: [] }),
  cohere: (c) => c.chat({ model: "m", messages: [] }),
  "aws-bedrock": (c) => c.send(new ConverseCommand({ modelId: "m", messages: [] })),
  tavily: (c) => c.search("x"),
  exa: (c) => c.search("x"),
  firecrawl: (c) => c.scrape("https://x.test"),
  resend: (c) => c.emails.send({ from: "a@x.test", to: "b@x.test", subject: "x", html: "x" }),
  postmark: (c) => c.sendEmail({ From: "a@x.test", To: "b@x.test", Subject: "x", TextBody: "x" }),
  sendgrid: (c) => c.send({ from: "a@x.test", to: "b@x.test", subject: "x", text: "x" }),
  deepgram: (c) => c.listen.v1.media.transcribeUrl({ url: "https://x.test" } as never),
  assemblyai: (c) => c.transcripts.transcribe({ audio: "https://x.test" }),
  elevenlabs: (c) => c.textToSpeech.convert("v", { text: "x", modelId: "m" }),
  openrouter: (c) => c.chat.send({ chatRequest: { model: "m", messages: [] } }),
  together: (c) => c.chat.completions.create({ model: "m", messages: [] }),
  fireworks: (c) => c.chat.completions.create({ model: "m", messages: [] }),
  deepseek: (c) => c.chat.completions.create({ model: "m", messages: [] }),
  xai: (c) => c.responses.create({ model: "m", input: "x" }),
  perplexity: (c) => c.chat.completions.create({ model: "sonar", messages: [] }),
  cerebras: (c) => c.chat.completions.create({ model: "m", messages: [] }),
  voyage: (c) => c.embed({ model: "m", input: "x" }),
  cartesia: (c) => c.tts.generate({ model_id: "m", transcript: "x", voice: { mode: "id", id: "v" }, output_format: { container: "wav", encoding: "pcm_s16le", sample_rate: 8000 } }),
  replicate: (c) => c.predictions.create({ model: "o/m", input: {} }),
  apify: (c) => c.actor("o/a").call({}),
  linkup: (c) => c.search({ query: "x", depth: "standard", outputType: "searchResults" }),
  parallel: (c) => c.search({ search_queries: ["x"] } as never),
  scrapingbee: (c) => c.htmlApi({ url: "https://x.test" }),
  deepl: (c) => c.translateText("x", null, "de"),
  "google-maps": (c) => c.geocode({ params: { address: "x", key: "k" } }),
  browserbase: (c) => c.search.web({ query: "x" }),
  mapbox: (c) => geocoding(c).forwardGeocode({ query: "x" }).send(),
  x: (c) => c.v2.singleTweet("1"),
  pinecone: (c) => c.index({ host: base }).query({ vector: [1], topK: 1 }),
  turbopuffer: (c) => c.namespace("n").query({ top_k: 1, rank_by: ["id", "asc"] }),
  twilio: (c) => c.messages.create({ to: "+14155550100", from: "+14155550101", body: "x" }),
  telnyx: (c) => c.messages.send({ to: "+14155550100", from: "+14155550101", text: "x" }),
  mailgun: (c) => c.messages.create("x.test", { from: "a@x.test", to: "b@x.test", subject: "x", text: "x" }),
  brevo: (c) => c.transactionalEmails.sendTransacEmail({ sender: { email: "a@x.test" }, to: [{ email: "b@x.test" }], subject: "x", textContent: "x" }),
  mailersend: (c) => c.email.send(new EmailParams().setFrom(new Sender("a@x.test")).setTo([new Recipient("b@x.test")]).setSubject("x").setText("x")),
  "aws-ses": (c) => c.send(new SendEmailCommand({ FromEmailAddress: "a@x.test", Destination: { ToAddresses: ["b@x.test"] }, Content: { Simple: { Subject: { Data: "x" }, Body: { Text: { Data: "x" } } } } })),
  "aws-textract": (c) => c.send(new DetectDocumentTextCommand({ Document: { Bytes: new Uint8Array([1]) } })),
  "aws-polly": (c) => c.send(new SynthesizeSpeechCommand({ Text: "x", OutputFormat: "mp3", VoiceId: "Joanna", Engine: "neural" })),
};

