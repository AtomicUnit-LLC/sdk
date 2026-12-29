import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SERVICE_NAMES } from "../src/adapters/services.js";
import { DECIMAL_PATTERN, METRIC_PATTERN, METRICS, PROVIDER_PATTERN } from "../src/schema.js";
// @ts-expect-error: plain JavaScript, without types.
import { servicesMarkdown } from "../scripts/services.mjs";

/** The list of services in the guide, and the checking script that reads it. Needs the package built. */
interface Usage { metric: string; unit: string; model_id: string; quantity: string; per: string }
interface Service { id: string; name: string; record: string; packages: string[]; hosts?: string[]; pricing_url?: string; note?: string; cost?: string; usage?: Usage[]; wrap?: { as: string; package: string; tested: string } }
const root = path.resolve(import.meta.dirname, "..");
const guide = path.join(root, "guide");
const SERVICE_LIST = JSON.parse(readFileSync(path.join(guide, "services.json"), "utf8")) as { services: Service[]; frameworks: { package: string; tested?: string[] }[] };
const services = SERVICE_LIST.services;

describe("the service list", () => {
  it("is well formed", () => {
    expect(new Set(services.map((s) => s.id)).size).toBe(services.length);
    expect(new Set(services.map((s) => s.name)).size).toBe(services.length);
    const packages = services.flatMap((s) => s.packages);
    expect(new Set(packages).size).toBe(packages.length);
    for (const s of services) {
      expect(s.id, s.id).toMatch(PROVIDER_PATTERN);
      expect(["adapter", "usage", "cost", "revenue", "fixed"]).toContain(s.record);
      expect(Boolean(s.usage?.length), `${s.id} has metrics exactly when it is recorded as usage`).toBe(s.record === "usage");
      expect(Boolean(s.cost), `${s.id} says where its amount comes from exactly when it is recorded as cost`).toBe(s.record === "cost");
      if (s.pricing_url) expect(new URL(s.pricing_url).protocol).toBe("https:");
      else expect(s.note, `${s.id} says why it has no pricing page`).toBeTruthy();
      for (const h of s.hosts ?? []) expect(h, s.id).toMatch(/^(\*[.-])?[a-z0-9-]+(\.[a-z0-9-]+)+(\/api)?$/);
      for (const u of s.usage ?? []) {
        expect(u.metric).toMatch(METRIC_PATTERN);
        expect(u.per).toMatch(DECIMAL_PATTERN);
        expect(Number(u.per)).toBeGreaterThan(0);
        for (const k of ["unit", "model_id", "quantity"] as const) expect(u[k].trim(), `${s.id} ${u.metric} ${k}`).not.toBe("");
      }
      // Token metrics use the names the adapters use, so the same list prices apply.
      for (const u of (s.usage ?? []).filter((u) => u.metric.endsWith("_tokens"))) expect(Object.values(METRICS) as string[]).toContain(u.metric);
    }
  });

  it("says which clients can be wrapped, as the SDK has them", () => {
    const wrapped = services.filter((s) => s.wrap);
    expect([...new Set(wrapped.map((s) => s.wrap!.as))].sort()).toEqual([...SERVICE_NAMES].sort());
    const sdk = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
    const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")) as { packages: Record<string, { version: string }> };
    const providers = readFileSync(path.join(guide, "references/providers.md"), "utf8");
    for (const { id, packages, wrap, note } of wrapped) {
      // A service without a client of its own is called with OpenAI's, and says so.
      if (wrap!.package === "openai") expect([packages, note], id).toEqual([[], expect.stringContaining("`openai` client")]);
      else expect(services.find((s) => s.id === wrap!.as)?.packages, id).toContain(wrap!.package);
      if (id === wrap!.as && wrap!.package !== "openai") expect(packages).toContain(wrap!.package);
      // The tests run with this version.
      expect(sdk.devDependencies, id).toHaveProperty([wrap!.package]);
      expect(lock.packages[`node_modules/${wrap!.package}`]?.version, id).toBe(wrap!.tested);
      if (wrap!.package === "openai") expect(providers).toMatch(new RegExp(`^\\| \`openai\` \\|.* ${wrap!.tested.replaceAll(".", "\\.")} \\|$`, "m"));
      else expect(providers).toContain(`| \`${wrap!.package}\` | ${wrap!.tested} |`);
    }
    const ai = SERVICE_LIST.frameworks.find((f) => f.package === "ai")!;
    expect(["ai-5", "ai-6", "ai"].map((k) => lock.packages[`node_modules/${k}`]?.version)).toEqual(ai.tested);
    expect(providers).toContain(`| \`ai\` (Vercel AI SDK) | ${ai.tested!.join(", ")} |`);
    for (const p of ["@langchain/openai", "@langchain/anthropic"]) expect([lock.packages[`node_modules/${p}`]?.version]).toEqual(SERVICE_LIST.frameworks.find((f) => f.package === p)!.tested);
  });

  it("keeps every package the checking script knew before it", () => {
    const before = ["@tavily/core", "tavily", "exa-js", "resend", "@sendgrid/mail", "postmark", "twilio", "@mendable/firecrawl-js", "@pinecone-database/pinecone", "replicate", "@deepgram/sdk", "@elevenlabs/elevenlabs-js", "@google/genai", "@mistralai/mistralai", "cohere-ai", "groq-sdk", "ai", "@aws-sdk/client-bedrock-runtime", "@anthropic-ai/bedrock-sdk", "@anthropic-ai/vertex-sdk", "apify-client", "browserbase", "@browserbasehq/sdk"];
    const known = [...services.filter((s) => s.record !== "fixed").flatMap((s) => s.packages), ...SERVICE_LIST.frameworks.map((f) => f.package)];
    for (const p of before) expect(known, p).toContain(p);
  });

  it("is in the guide as references/services.md, made from the list", () => {
    expect(readFileSync(path.join(guide, "references/services.md"), "utf8"), "Run npm run services:build").toBe(servicesMarkdown(SERVICE_LIST));
    expect(readFileSync(path.join(guide, "SKILL.md"), "utf8")).toContain("references/services.md");
  });

});

describe("the checking script", () => {
  const dirs: string[] = [];
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

  /** An app with these packages, manifest and source file, checked by the script where it is in the package. */
  function check(deps: string[], services: Record<string, string>, source: string) {
    const dir = mkdtempSync(path.join(tmpdir(), "atomicunit-services-"));
    dirs.push(dir);
    const app = path.join(dir, "app");
    const pkg = path.join(dir, "pkg");
    mkdirSync(path.join(app, "lib"), { recursive: true });
    mkdirSync(path.join(pkg, "guide"), { recursive: true });
    // As in the published package: the script at its root, the list in guide/.
    cpSync(path.join(guide, "scripts/validate-integration.mjs"), path.join(pkg, "validate-integration.mjs"));
    cpSync(path.join(guide, "services.json"), path.join(pkg, "guide/services.json"));
    writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "app", dependencies: Object.fromEntries(deps.map((d) => [d, "1.0.0"])) }));
    writeFileSync(path.join(app, "atomicunit.json"), JSON.stringify({ policy_revision: 1, services }));
    writeFileSync(path.join(app, "lib/paid.ts"), source);
    const run = spawnSync(process.execPath, [path.join(pkg, "validate-integration.mjs"), "--dir", app, "--json"], { encoding: "utf8" });
    const { results } = JSON.parse(run.stdout) as { results: { id: string; status: string; evidence: string }[] };
    return (id: string) => results.find((r) => r.id === id);
  }

  it("finds services from the list, those billed as a plan, and wrong ids", () => {
    const r = check(["twilio", "@supabase/supabase-js", "@tavily/core", "@googlemaps/google-maps-services-js"], { tavily: "recordUsage" }, `
      atomicunit.recordUsage({ provider: "Twilio", modelId: "sms-us", usage: [{ metric: "sms_segments", quantity: 1 }] });
      atomicunit.recordUsage({ provider: "tavily", modelId: "search-basic", usage: [{ metric: "searches", quantity: 1 }] });`);
    expect(r("inventory:services")).toMatchObject({ status: "fail" });
    expect(r("inventory:services")?.evidence).toMatch(/twilio, @googlemaps\/google-maps-services-js/);
    expect(r("inventory:fixed_costs")).toMatchObject({ status: "unknown" });
    expect(r("inventory:fixed_costs")?.evidence).toMatch(/^Supabase is billed as a plan/);
    expect(r("services:ids")).toMatchObject({ status: "fail" });
    expect(r("services:ids")?.evidence).toContain(`"Twilio" in lib/paid.ts (use "twilio")`);
    // The file records one service the list doesn't recognize by that spelling, so its metrics can't be judged.
    expect(r("services:metrics")).toBeUndefined();
  });

  it.each([["named", "named"], ["anonymous", "anonymous"], ["named", "anonymous"], ["disabled", "disabled"]])("finds nothing wrong with the real SDK when customers are %s and users %s", (customer, user) => {
    const dir = mkdtempSync(path.join(tmpdir(), "atomicunit-services-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, "lib"));
    mkdirSync(path.join(dir, "node_modules/@atomicunit"), { recursive: true });
    const sdk = root;
    symlinkSync(sdk, path.join(dir, "node_modules/@atomicunit/sdk"));
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app", type: "module", dependencies: { "@atomicunit/sdk": "*" } }));
    writeFileSync(path.join(dir, "lib/atomicunit.ts"), `import { createAtomicUnit } from "@atomicunit/sdk";\nexport const atomicunit = createAtomicUnit({ policy: { revision: 1, customer: "${customer}", user: "${user}", feature: "named", agent: "named", activity: "named" } });\n`);
    const run = spawnSync(process.execPath, [path.join(guide, "scripts/validate-integration.mjs"), "--dir", dir, "--json"], { encoding: "utf8", env: { PATH: process.env.PATH, NODE_ENV: "test" } });
    const behavior = (JSON.parse(run.stdout) as { results: { id: string; status: string; evidence: string }[] }).results.filter((r) => r.id.startsWith("behavior:"));
    expect(behavior).toHaveLength(9);
    expect(behavior.filter((r) => r.status !== "pass")).toEqual([]);
    expect(behavior.find((r) => r.id === "behavior:policy")!.evidence).toContain("With this app's policy");
  });

  it("passes when they are recorded as the list says", () => {
    const r = check(["twilio", "@supabase/supabase-js", "@tavily/core"], { twilio: "recordUsage", tavily: "recordUsage", supabase: "fixed cost" }, `
      atomicunit.recordUsage({ provider: "twilio", modelId: "sms-us", usage: [{ metric: "sms_segments", quantity: 1 }] });
      atomicunit.recordUsage({ provider: "tavily", modelId: "search-basic", usage: [{ metric: "api_credits", quantity: 1 }] });
      atomicunit.recordCost({ provider: "acme-data", amount: "0.04", currency: "USD", sourceId: id });`);
    expect(r("inventory:services")).toMatchObject({ status: "pass" });
    expect(r("inventory:fixed_costs")).toBeUndefined();
    expect(r("services:ids")).toMatchObject({ status: "pass" });
  });

  it("knows wrapped clients, and warns when a service is also recorded by hand", () => {
    const manifest = { groq: "adapter" };
    const ok = check(["groq-sdk"], manifest, `export const groq = atomicunit.wrap("groq", new Groq());`);
    expect(ok("clients:groq-sdk")).toMatchObject({ status: "pass" });
    expect(ok("clients:@mistralai/mistralai")).toBeUndefined();
    const both = check(["groq-sdk"], manifest, `export const groq = atomicunit.wrap("groq", new Groq());
      atomicunit.recordUsage({ provider: "groq", modelId: "m", usage: [{ metric: "output_tokens", quantity: 1 }] });`);
    expect(both("clients:groq-sdk")).toMatchObject({ status: "unknown" });
    expect(both("clients:groq-sdk")?.evidence).toMatch(/count twice/);
    const hand = check(["@google/genai"], { google: "recordUsage" }, `atomicunit.recordUsage({ provider: "google-vertex", modelId: "m", usage: [{ metric: "output_tokens", quantity: 1 }] });`);
    expect(hand("clients:@google/genai")).toMatchObject({ status: "pass" });
    expect(check(["resend"], { resend: "adapter" }, "")("clients:resend")).toMatchObject({ status: "unknown" });
  });

  it("knows services called with OpenAI's client by their address", () => {
    const right = check(["openai"], { deepseek: "adapter" }, `import OpenAI from "openai";
      export const deepseek = atomicunit.wrap("deepseek", new OpenAI({ baseURL: "https://api.deepseek.com" }));`);
    expect(right("clients:openai")).toMatchObject({ status: "pass" });
    expect(right("clients:deepseek")).toMatchObject({ status: "pass" });
    expect(right("clients:xai")).toBeUndefined();
    const wrong = check(["openai"], { openai: "adapter" }, `import OpenAI from "openai";
      export const deepseek = atomicunit.wrapOpenAI(new OpenAI({ baseURL: "https://api.deepseek.com" }));`);
    expect(wrong("clients:deepseek")).toMatchObject({ status: "unknown", evidence: expect.stringContaining('atomicunit.wrap("deepseek", client)') });
    // Another service's own client next to a bare OpenAI client doesn't hide it.
    const bare = check(["openai", "@openrouter/sdk"], { openai: "adapter", openrouter: "adapter" }, `import OpenAI from "openai";
      export const openai = new OpenAI();
      export const router = atomicunit.wrap("openrouter", new OpenRouter());`);
    expect(bare("clients:openai")).toMatchObject({ status: "fail" });
    expect(bare("clients:@openrouter/sdk")).toMatchObject({ status: "pass" });
    expect(check(["openai"], {}, "")("clients:deepseek")).toBeUndefined();
  });

  it("asks about services called by their address, without their package", () => {
    const at = (url: string, services: Record<string, string> = {}, more = "") => (id: string) => check([], services, `${more} export const run = () => fetch("${url}", { method: "POST" });`)(`address:${id}`);
    expect(at("https://api.tavily.com/search")("tavily")).toMatchObject({ status: "unknown", evidence: expect.stringContaining("lib/paid.ts") });
    expect(at("https://us-central1-aiplatform.googleapis.com/v1/x")("google-vertex")).toMatchObject({ status: "unknown" });
    expect(at("https://aws-us-east-1.turbopuffer.com/v2/x")("turbopuffer")).toMatchObject({ status: "unknown" });
    expect(at("https://api.openai.com/v1/responses")("openai")).toMatchObject({ status: "unknown" });
    // Links to a service's site, addresses that only look like it, and comments.
    expect(at("https://openrouter.ai/docs")("openrouter")).toBeUndefined();
    expect(at("https://docs.turbopuffer.com/x")("turbopuffer")).toBeUndefined();
    expect(at("https://api.x.com/2/tweets")("xai")).toBeUndefined();
    expect(at("https://api.openai.com.example.com/v1")("openai")).toBeUndefined();
    expect(at("/api", {}, "/* https://api.tavily.com/search */")("tavily")).toBeUndefined();
    // Recorded by hand, wrapped, or reviewed.
    expect(at("https://api.tavily.com/search", {}, `atomicunit.recordUsage({ provider: "tavily", modelId: "m", usage: [] });`)("tavily")).toBeUndefined();
    expect(at("https://api.openai.com/v1", {}, `atomicunit.wrapOpenAI(new OpenAI());`)("openai")).toBeUndefined();
    expect(at("https://api.tavily.com/search", { tavily: "free plan" })("tavily")).toBeUndefined();
  });

  it("checks that the AI SDK's providers are wrapped, and models named as text", () => {
    const uses = `import { generateText } from "ai"; import { openai as bare } from "@ai-sdk/openai";`;
    const result = (source: string) => check(["ai", "@ai-sdk/openai"], { openai: "adapter", ai: "adapter" }, uses + source)("clients:ai");
    expect(result(`const openai = atomicunit.wrapAISDK(bare); generateText({ model: openai("gpt-5.5"), prompt });`)).toMatchObject({ status: "pass" });
    expect(result(`generateText({ model: bare("gpt-5.5"), prompt });`)).toMatchObject({ status: "unknown", evidence: expect.stringContaining("nothing is wrapped") });
    const text = `generateText({ model: "openai/gpt-5.5", prompt });`;
    expect(result(text)).toMatchObject({ status: "unknown", evidence: expect.stringContaining("AI_SDK_DEFAULT_PROVIDER") });
    expect(result(`globalThis.AI_SDK_DEFAULT_PROVIDER = atomicunit.wrapAISDK(gateway); ${text}`)).toMatchObject({ status: "pass" });
  });

  it("checks that LangChain's models and the Claude Agent SDK are wrapped", () => {
    const chain = (source: string, deps: string[] = []) => check(["@langchain/openai", "@langchain/core", "langchain", ...deps], {}, source);
    const made = `import { ChatOpenAI } from "@langchain/openai"; const model = new ChatOpenAI({ model: "gpt-5.5" });`;
    expect(chain(made)("clients:langchain")).toMatchObject({ status: "fail", evidence: expect.stringContaining("aren't measured") });
    expect(chain(`${made} atomicunit.recordUsage({ provider: "openai", modelId: "m", usage });`)("clients:langchain")).toMatchObject({ status: "unknown" });
    expect(chain(`${made} atomicunit.wrapLangChain(model);`)("clients:langchain")).toMatchObject({ status: "pass" });
    expect(chain("")("clients:langchain")).toMatchObject({ status: "unknown" });
    expect(chain(`import { createAgent } from "langchain"; createAgent({ model: "openai:gpt-5.5" });`)("langchain_named_models")).toMatchObject({ status: "fail" });
    expect(chain(`import { createAgent } from "langchain"; createAgent({ model });`)("langchain_named_models")).toBeUndefined();
    expect(chain("", ["@langchain/groq"])("langchain_other_models")).toMatchObject({ status: "unknown", evidence: expect.stringContaining("@langchain/groq") });
    const agent = (source: string) => check(["@anthropic-ai/claude-agent-sdk"], {}, source)("clients:@anthropic-ai/claude-agent-sdk");
    const uses = `import { query } from "@anthropic-ai/claude-agent-sdk";`;
    expect(agent(`${uses} for await (const m of query({ prompt }));`)).toMatchObject({ status: "fail" });
    expect(agent(`${uses} export const ask = atomicunit.wrapClaudeAgent(query);`)).toMatchObject({ status: "pass" });
    expect(agent(`import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";`)).toMatchObject({ status: "unknown" });
    expect(check(["openai"], {}, "")("clients:langchain")).toBeUndefined();
  });

  it("reports a metric the list doesn't have for that service", () => {
    const r = check(["@tavily/core"], { tavily: "recordUsage" }, `
      atomicunit.recordUsage({ provider: "tavily", modelId: "search-basic", usage: [{ metric: "searches", quantity: 1 }] });`);
    expect(r("services:metrics")).toMatchObject({ status: "unknown" });
    expect(r("services:metrics")?.evidence).toContain("searches in lib/paid.ts");
  });
});
