#!/usr/bin/env node
/**
 * Checks an AtomicUnit integration from inside the app's folder.
 *
 *   node validate-integration.mjs [--dir <path>] [--json] [--send-test-event]
 *
 * Without --send-test-event it makes no network requests. It never prints a key. Reading source code shows what is
 * probably instrumented, not that everything is; anything it can't tell is reported as "unknown".
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const dir = path.resolve(args.includes("--dir") ? (args[args.indexOf("--dir") + 1] ?? ".") : ".");
const results = [];
/** status: pass | fail | unknown | skipped */
const add = (id, status, evidence) => results.push({ id, status, evidence });
const read = (f) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const json = (f) => {
  try {
    return JSON.parse(read(f));
  } catch {
    return null;
  }
};
const list = (a, n = 5) => (a.length > n ? `${a.slice(0, n).join(", ")} and ${a.length - n} more` : a.join(", "));

const TESTED = { "@anthropic-ai/sdk": { from: [0, 100], tested: ["0.100.0", "1.16.0", "1.21.0"] }, openai: { from: [5, 0], tested: ["5.23.2", "6.49.0", "7.79.0", "7.82.1"] } };
/**
 * AtomicUnit's service list: in the package at guide/services.json, in the skill next to SKILL.md. A prompt to review,
 * not a complete list of what costs money.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const SERVICE_LIST = [path.join(here, "guide/services.json"), path.join(here, "../services.json")].map(json).find((l) => Array.isArray(l?.services)) ?? null;
const SERVICES = SERVICE_LIST?.services ?? [];
/** Services the SDK measures when their official client is wrapped with `wrap`. Vertex AI shares Gemini's client. */
const WRAPPABLE = SERVICES.filter((s) => s.wrap && s.wrap.as === s.id);
/** Services called with OpenAI's client, pointed at their address. */
const COMPATIBLE = { openrouter: "openrouter.ai", together: "api.together.", fireworks: "api.fireworks.ai", deepseek: "api.deepseek.com", xai: "api.x.ai", perplexity: "api.perplexity.ai", cerebras: "api.cerebras.ai" };
const serviceOfPackage = (p) => SERVICES.find((s) => s.packages.includes(p));
/** Packages whose use usually costs money per call. */
const BILLABLE = SERVICE_LIST
  ? [...SERVICES.filter((s) => s.record !== "fixed").flatMap((s) => s.packages), ...SERVICE_LIST.frameworks.map((f) => f.package)]
  : ["@tavily/core", "tavily", "exa-js", "resend", "@sendgrid/mail", "postmark", "twilio", "@mendable/firecrawl-js", "@pinecone-database/pinecone", "replicate", "@deepgram/sdk", "@elevenlabs/elevenlabs-js", "@google/genai", "@mistralai/mistralai", "cohere-ai", "groq-sdk", "ai", "@aws-sdk/client-bedrock-runtime", "@anthropic-ai/bedrock-sdk", "@anthropic-ai/vertex-sdk", "apify-client", "browserbase", "@browserbasehq/sdk"];

// --- The app's files -------------------------------------------------------------------------------------------
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "public", "vendor"]);
const files = [];
(function walk(d) {
  for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) {
    if (e.name.startsWith(".") || SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e.name) && files.length < 20_000) files.push(f);
  }
})(dir);
const isTest = (f) => /(^|\/)(tests?|__tests__|e2e|eval)[^/]*\/|\.(test|spec)\./.test(f);
// Comments are removed so a commented-out call doesn't count. Strings are left alone.
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const sources = files.map((f) => ({ file: path.relative(dir, f), text: read(f) })).map((s) => ({ ...s, code: code(s.text), test: isTest(s.file) }));
const app = sources.filter((s) => !s.test);
const using = (re, from = app) => from.filter((s) => re.test(s.code)).map((s) => s.file);

const pkg = json(path.join(dir, "package.json"));
const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
/** Finds an installed package here or in a parent folder, as Node does. */
function installed(name) {
  for (let d = dir; ; d = path.dirname(d)) {
    const p = path.join(d, "node_modules", name);
    const found = json(path.join(p, "package.json"));
    if (found) return { path: p, version: found.version };
    if (path.dirname(d) === d) return null;
  }
}

// --- Setup -----------------------------------------------------------------------------------------------------
if (!pkg) add("project", "fail", `No package.json in ${dir}`);
add("node_version", Number(process.versions.node.split(".")[0]) >= 22 ? "pass" : "fail", `Node ${process.versions.node}; 22 or later is needed`);
const sdk = installed("@atomicunit/sdk");
const [major, minor, patch] = (sdk?.version ?? "0.0.0").split(".").map((n) => Number.parseInt(n, 10) || 0);
// Older versions could end the process when an OpenAI call failed.
const current = sdk && (major > 0 || minor > 6 || (minor === 6 && patch >= 1));
add("sdk_installed", current && deps["@atomicunit/sdk"] ? "pass" : "fail", !sdk ? "@atomicunit/sdk is not installed" : !current ? `@atomicunit/sdk ${sdk.version} is too old for this script; install the version AtomicUnit's Setup gives` : `@atomicunit/sdk ${sdk.version}${deps["@atomicunit/sdk"] ? "" : ", but it isn't listed in package.json"}`);

for (const [name, { from, tested }] of Object.entries(TESTED)) {
  const v = installed(name)?.version;
  if (!deps[name]) add(`adapter_version:${name}`, "skipped", "Not used by this app");
  else if (!v) add(`adapter_version:${name}`, "unknown", "Listed in package.json but not installed");
  else {
    const [major, minor] = v.split(".").map(Number);
    const supported = major > from[0] || (major === from[0] && minor >= from[1]);
    add(`adapter_version:${name}`, !supported ? "fail" : tested.includes(v) ? "pass" : "unknown", !supported ? `${v} is older than the supported ${from.join(".")}` : tested.includes(v) ? `${v} is a tested version` : `${v} wasn't tested; ${list(tested)} were. The behavior checks below still apply`);
  }
}

const creators = using(/\bcreateAtomicUnit\s*\(/);
const module = creators.length === 1 ? app.find((s) => s.file === creators[0]) : undefined;
add("one_client", module ? "pass" : "fail", module ? `Created in ${module.file}` : creators.length ? `Created in ${creators.length} files: ${list(creators)}. Keep one` : "createAtomicUnit is never called");
const dry = using(/\bdryRun\s*:\s*true\b/);
if (dry.length || /^(1|true|yes)$/i.test(process.env.ATOMICUNIT_DRY_RUN?.trim() ?? "")) add("dry_run_off", dry.length ? "fail" : "unknown", dry.length ? `dryRun is switched on in ${list(dry)}, so no costs are recorded. Use the variable ATOMICUNIT_DRY_RUN for a trial instead` : "ATOMICUNIT_DRY_RUN is set here, so nothing is sent. Make sure it isn't set where the app is deployed");
const importers = using(/from\s+["']@atomicunit\/sdk["']|require\(["']@atomicunit\/sdk["']\)/);
const clientSide = app.filter((s) => importers.includes(s.file) && /^\s*["']use client["']/.test(s.text)).map((s) => s.file);
add("server_only", clientSide.length ? "fail" : "pass", clientSide.length ? `Imported by browser code: ${list(clientSide)}` : "No \"use client\" file imports the SDK directly. Indirect imports aren't checked");

const literal = sources.filter((s) => /atomicunit_(live|test)_[A-Za-z0-9_-]{43}/.test(s.text)).map((s) => s.file);
const exposed = sources.filter((s) => /NEXT_PUBLIC_\w*ATOMICUNIT/.test(s.text)).map((s) => s.file);
const example = [".env.example", ".env.sample"].filter((f) => /ATOMICUNIT_(INGESTION_KEY\s*=\s*["']?atomicunit_|ID_SECRET\s*=\s*["']?[^\s"'#<]{16})/.test(read(path.join(dir, f))));
const bareSecret = app.filter((s) => /\bidSecret\s*:\s*["'`]/.test(s.code)).map((s) => s.file);
add("key_not_in_code", literal.length || exposed.length || example.length || bareSecret.length ? "fail" : "pass",
  literal.length || example.length ? `A key or secret is written in ${list([...literal, ...example])}. Remove it, and revoke that key`
    : bareSecret.length ? `idSecret is written out in ${list(bareSecret)}. Read it from process.env.ATOMICUNIT_ID_SECRET`
      : exposed.length ? `A NEXT_PUBLIC_ variable would expose the key to browsers: ${list(exposed)}` : `No key in ${sources.length} source files`);
const ignored = read(path.join(dir, ".gitignore"));
const envFiles = [".env.local", ".env"].filter((f) => existsSync(path.join(dir, f)));
if (envFiles.length) add("env_ignored", /^\s*\/?\.env/m.test(ignored) ? "pass" : existsSync(path.join(dir, ".git")) ? "fail" : "unknown", /^\s*\/?\.env/m.test(ignored) ? ".gitignore covers .env files" : "No .env rule in this folder's .gitignore");
const setting = (name) => process.env[`ATOMICUNIT_${name}`]?.trim() || undefined;
const key = setting("INGESTION_KEY");
// Only asks whether the line exists and has a value; the value isn't kept or shown.
const inFile = envFiles.find((f) => /^\s*(export\s+)?ATOMICUNIT_INGESTION_KEY\s*=\s*["']?atomicunit_/m.test(read(path.join(dir, f))));
add("key_present", key || inFile ? "pass" : "unknown", key ? "The ingestion key is set" : inFile ? `The ingestion key is in ${inFile}` : "ATOMICUNIT_INGESTION_KEY isn't set here. The owner adds it");
if (deps.next) {
  add("serverless_delivery", module && /\bbackground\b/.test(module.code) ? "pass" : "fail", module && /\bbackground\b/.test(module.code) ? "The client has `background`" : "Pass `background: after` to createAtomicUnit, or costs can be lost on Vercel");
  const edge = app.filter((s) => /runtime\s*=\s*["'](edge|experimental-edge)["']/.test(s.code) && /@atomicunit\/sdk|\batomicunit\b/i.test(s.code)).map((s) => s.file);
  if (edge.length) add("edge_runtime", "fail", `The SDK doesn't run on the Edge runtime: ${list(edge)}`);
}

// --- Provider clients ------------------------------------------------------------------------------------------
for (const [name, ctor, wrap] of [["@anthropic-ai/sdk", "Anthropic", "wrapAnthropic"], ["openai", "OpenAI", "wrapOpenAI"]]) {
  const made = app.filter((s) => s.code.includes(`"${name}"`) || s.code.includes(`'${name}'`)).filter((s) => new RegExp(`new\\s+${ctor}\\s*\\(`).test(s.code));
  if (!made.length) {
    add(`clients:${name}`, deps[name] ? "unknown" : "skipped", deps[name] ? `No \`new ${ctor}(\` found. If the client is created another way, check it by hand` : "Not used by this app");
    continue;
  }
  const n = (s, re) => (s.code.match(re) ?? []).length;
  // A client for another service that answers like OpenAI is wrapped with that service's id.
  const compatible = name === "openai" ? new RegExp(`\\.wrap\\s*\\(\\s*["'\`](?:${Object.keys(COMPATIBLE).join("|")})["'\`]\\s*,(?!\\s*new\\s+(?!OpenAI\\b))`, "g") : null;
  const bare = made.filter((s) => n(s, new RegExp(`new\\s+${ctor}\\s*\\(`, "g")) > n(s, new RegExp(`${wrap}\\s*\\(`, "g")) + (compatible ? n(s, compatible) : 0)).map((s) => s.file);
  const elsewhere = using(new RegExp(`${wrap}\\s*\\(`)).filter((f) => !made.some((s) => s.file === f));
  add(`clients:${name}`, !bare.length ? "pass" : elsewhere.length ? "unknown" : "fail",
    !bare.length ? `Created and wrapped in ${list(made.map((s) => s.file))}` : `Created without ${wrap} in ${list(bare)}${elsewhere.length ? `; ${wrap} is used in ${list(elsewhere)}. Check that it covers them` : ""}`);
}

for (const { id, name, packages, wrap } of WRAPPABLE) {
  const wrapped = using(new RegExp(`\\.wrap\\s*\\(\\s*["'\`]${id}["'\`]`));
  // With OpenAI's client, only the address shows that the app calls this service.
  const address = COMPATIBLE[id] && deps.openai ? app.filter((s) => s.code.includes(COMPATIBLE[id])).map((s) => s.file) : [];
  if (!deps[wrap.package] && !address.length) continue;
  if (!packages.includes(wrap.package) && !address.length && !wrapped.length) continue;
  const version = installed(wrap.package)?.version;
  const same = SERVICES.filter((s) => s.wrap?.as === id).map((s) => s.id).join("|");
  const byHand = app.filter((s) => /\brecord(Usage|Cost)\s*\(/.test(s.code) && new RegExp(`\\bprovider\\s*:\\s*["'\`](${same})["'\`]`).test(s.code)).map((s) => s.file);
  if (wrapped.length && version) add(`adapter_version:${packages.includes(wrap.package) ? wrap.package : id}`, version === wrap.tested ? "pass" : "unknown", version === wrap.tested ? `${version} is the tested version` : `${version} wasn't tested; ${wrap.tested} was. Check that its costs arrive`);
  if (wrapped.length) add(`clients:${packages.includes(wrap.package) ? wrap.package : id}`, byHand.length ? "unknown" : "pass", byHand.length ? `Wrapped in ${list(wrapped)}, and also recorded by hand in ${list(byHand)}. Keep that only for calls the wrapper doesn't measure, or they count twice. It measures: ${wrap.calls}` : `Wrapped in ${list(wrapped)}`);
  else add(`clients:${packages.includes(wrap.package) ? wrap.package : id}`, byHand.length ? "pass" : "unknown", byHand.length ? `Recorded by hand in ${list(byHand)}. atomicunit.wrap("${id}", client) can do it instead` : `Not wrapped. If the app calls ${name}, use atomicunit.wrap("${id}", client)`);
}

// A service can also be called by its address, without its package. Nothing measures that by itself. An address alone
// doesn't prove a paid call, so this asks and never fails.
const reviewed = json(path.join(dir, "atomicunit.json"))?.services ?? {};
for (const { id, name, hosts, wrap } of SERVICES.filter((s) => s.hosts && !Object.hasOwn(reviewed, s.id))) {
  if (results.some((r) => r.id === `clients:${id}` && r.status !== "skipped")) continue;
  // "*" is anything before the rest, such as a region, but not the service's own site.
  const address = new RegExp("//(?:" + hosts.map((h) => h.replaceAll(".", "\\.").replace("*", "(?!www|docs)[^\\s\"'/]+")).join("|") + ")(?![\\w.-])");
  const called = using(address);
  if (!called.length) continue;
  const measured = { anthropic: "wrapAnthropic|wrapAISDK|wrapLangChain", openai: "wrapOpenAI|wrapAISDK|wrapLangChain" }[id] ?? "wrapAISDK";
  if (using(new RegExp(`\\.(?:${measured})\\s*\\(|\\.wrap\\s*\\(\\s*["'\`](?:${wrap?.as ?? id})["'\`]|\\bprovider\\s*:\\s*["'\`]${id}["'\`]`)).length) continue;
  add(`address:${id}`, "unknown", `${name} is called by its address in ${list(called)}. Calls made without a wrapped client aren't measured: record them as references/services.md says, or list ${id} in atomicunit.json with a reason`);
}

// The AI SDK calls providers with its own code, so wrapping their official clients doesn't reach it.
const AI_SDK = SERVICE_LIST?.frameworks.find((f) => f.package === "ai");
if (deps.ai && AI_SDK?.tested) {
  const version = installed("ai")?.version;
  const uses = using(/\bfrom\s*["']ai["']|\brequire\(\s*["']ai["']\s*\)/);
  const wrapped = using(/\.wrapAISDK\s*\(/);
  // A model named as text goes through the gateway, unless the app sets another default.
  const named = /AI_SDK_DEFAULT_PROVIDER/.test(app.map((s) => s.code).join("\n")) ? [] : app.filter((s) => uses.includes(s.file) && /\bmodel\s*:\s*["'`][\w.-]+\/[\w.:-]+["'`]/.test(s.code)).map((s) => s.file);
  if (wrapped.length && version) {
    const known = AI_SDK.tested.some((t) => t.split(".")[0] === version.split(".")[0]);
    add("adapter_version:ai", known ? "pass" : "unknown", known ? `${version}: versions ${AI_SDK.tested.join(", ")} are tested` : `${version} wasn't tested; ${AI_SDK.tested.join(", ")} were. Check that its costs arrive`);
  }
  add("clients:ai", wrapped.length && !named.length ? "pass" : "unknown",
    named.length ? `Models are named as text in ${list(named)}. Those calls go through the AI Gateway and are measured only after globalThis.AI_SDK_DEFAULT_PROVIDER = atomicunit.wrapAISDK(gateway)`
      : wrapped.length ? `AI SDK providers are wrapped in ${list(wrapped)}. Check that every model the app uses comes from them`
        : uses.length ? `The AI SDK is used in ${list(uses)}, and nothing is wrapped. Use atomicunit.wrapAISDK(provider) for each provider` : "The AI SDK is installed. If the app calls models with it, use atomicunit.wrapAISDK(provider)");
}

// LangChain and the Claude Agent SDK make their own clients, so calls through them are missed without a word if nothing is wrapped.
const byHandAnywhere = using(/\.recordUsage\s*\(/);
const wrappedOr = (id, wrapper, files, what) => {
  const wrapped = using(new RegExp(`\\.${wrapper}\\s*\\(`));
  add(id, wrapped.length ? "pass" : files.length && !byHandAnywhere.length ? "fail" : "unknown",
    wrapped.length ? `Wrapped in ${list(wrapped)}. Check that every one the app uses comes from there`
      : files.length ? `${what} is used in ${list(files)}, and nothing is wrapped with atomicunit.${wrapper}, so those calls aren't measured${byHandAnywhere.length ? " unless the app records them by hand" : ""}`
        : `${what} is installed. If the app calls models with it, use atomicunit.${wrapper}`);
};
if (deps["@anthropic-ai/claude-agent-sdk"]) wrappedOr("clients:@anthropic-ai/claude-agent-sdk", "wrapClaudeAgent", using(/["']@anthropic-ai\/claude-agent-sdk["']/).filter((f) => app.some((s) => s.file === f && /\b(query|startup)\b/.test(s.code))), "The Claude Agent SDK");
if (deps["@langchain/openai"] || deps["@langchain/anthropic"]) wrappedOr("clients:langchain", "wrapLangChain", using(/new\s+(?:Azure)?(?:ChatOpenAI|ChatAnthropic|OpenAIEmbeddings)\s*\(/), "LangChain");
if (deps.langchain || deps["@langchain/core"]) {
  // A model named as text is made inside LangChain, out of reach.
  const named = app.filter((s) => /["']langchain(?:\/[\w/]+)?["']/.test(s.code) && (/\binitChatModel\s*\(/.test(s.code) || /\bmodel\s*:\s*["'`][\w.-]+:[\w./:-]+["'`]/.test(s.code))).map((s) => s.file);
  if (named.length) add("langchain_named_models", "fail", `LangChain is given a model as text in ${list(named)}, so its calls aren't measured. Create the model, such as new ChatOpenAI({ model }), and wrap it with atomicunit.wrapLangChain`);
  const others = Object.keys(deps).filter((d) => /^@langchain\/(google|groq|mistralai|aws|cohere|xai|deepseek|openrouter|community|ollama|cerebras|together|fireworks|perplexity)/.test(d));
  if (others.length) add("langchain_other_models", "unknown", `wrapLangChain doesn't measure models of ${list(others)}. If the app uses them, record their usage_metadata with recordUsage`);
}

// --- The reporting policy --------------------------------------------------------------------------------------
const DIMENSIONS = { customer: "accountId", user: "userId", feature: "featureId", agent: "agentId", activity: "activityId" };
const policyText = module && /\bpolicy\b\s*(?::\s*[A-Za-z][\w.]*\s*=|[:=])\s*\{([^}]*)\}/.exec(module.code)?.[1];
const policy = policyText === undefined || policyText === null ? null : Object.fromEntries([...policyText.matchAll(/\b(\w+)\s*:\s*(?:["'`](\w+)["'`]|(\d+))/g)].map((m) => [m[1], m[2] ?? Number(m[3])]));
const wrong = policy ? ["revision", ...Object.keys(DIMENSIONS)].filter((d) => (d === "revision" ? !(policy[d] >= 1) : !["named", "anonymous", "disabled"].includes(policy[d]))) : [];
const valid = policy && !wrong.length;
add("policy", valid ? "pass" : "fail", valid ? `Revision ${policy.revision}: ${Object.keys(DIMENSIONS).map((d) => `${d} ${policy[d]}`).join(", ")}`
  : policy ? `Missing or wrong in the policy: ${list(wrong)}. Until it is complete, only total costs are sent` : `No \`policy: { … }\` written out in ${module?.file ?? "the client module"}. Without one, only total costs are sent. Copy it from the instruction on the Setup page`);
const mode = (d) => (valid ? policy[d] : "disabled");
const tracked = Object.keys(DIMENSIONS).filter((d) => mode(d) !== "disabled");

// --- Context and inventory -------------------------------------------------------------------------------------
const contexts = using(/\.(withContext|withActivity|runWithContext)\s*\(/);
const manifest = json(path.join(dir, "atomicunit.json"));
if (!manifest) {
  add("manifest", "fail", "atomicunit.json is missing or isn't valid JSON");
} else if (valid) {
  add("manifest", manifest.policy_revision === policy.revision ? "pass" : "fail", manifest.policy_revision === policy.revision ? "atomicunit.json is for the policy in the code" : `atomicunit.json says policy revision ${manifest.policy_revision ?? "none"}, the code has ${policy.revision}`);
}

const ids = (name) => new Set(app.flatMap((s) => [...s.code.matchAll(new RegExp(`\\b${name}\\s*:\\s*["'\`]([^"'\`$]+)["'\`]`, "g"))].map((m) => m[1])));
const mentions = (name) => using(new RegExp(`\\b${name}\\b`));
// Without a value that isn't null, the id is never set: `agentId: null` only says there is none.
const setters = (id) => using(new RegExp(`\\b${id}\\b(?!\\s*:\\s*null\\b)`)).filter((f) => contexts.includes(f));
/** The ids named in a literal `featureNames: { … }`; null if there is none to read. */
const namedIn = (option) => {
  const found = app.flatMap((s) => [...s.code.matchAll(new RegExp(`\\b${option}\\s*[:=]\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]));
  return found.length ? new Set(found.flatMap((body) => [...body.matchAll(/["']?([A-Za-z0-9][A-Za-z0-9_.:|-]*)["']?\s*:\s*["'`]/g)].map((m) => m[1]))) : null;
};
const LISTS = { feature: "features", agent: "agents", activity: "activities" };
const EVIDENCE = ["verified by test", "found in code", "ambiguous", "unresolved"];
if (valid && !tracked.length) add("dimensions", "pass", "The policy tracks only total costs, so there is nothing else to check here");
for (const [d, id] of valid ? Object.entries(DIMENSIONS) : []) {
  const check = (status, evidence) => add(`tracks:${d}`, status, evidence);
  const set = setters(id);
  if (mode(d) === "disabled") {
    if (set.length) check("unknown", `Not tracked by the policy, but ${list(set)} sets ${id}. The SDK leaves it out; the code can go`);
    continue;
  }
  const entry = manifest?.dimensions?.[d];
  const source = typeof entry?.source === "string" ? entry.source.trim() : "";
  const none = /^not applicable\b[\s:,.-]*(.*)$/i.exec(source);
  if (!manifest) check(set.length ? "unknown" : "fail", set.length ? `${id} is set in ${list(set)}. atomicunit.json should say where it comes from` : `The policy tracks it, but ${id} is never set`);
  else if (!source) check("fail", `Not under "dimensions" in atomicunit.json. Say where it comes from, or "not applicable: why"`);
  else if (!EVIDENCE.includes(entry.evidence)) check("fail", `"evidence" in atomicunit.json must be one of: ${EVIDENCE.join(", ")}`);
  else if (none && !none[1]) check("fail", "\"not applicable\" needs a reason after it");
  else if (none && set.length) check("fail", `Marked not applicable, but ${list(set)} sets ${id}`);
  else if (none) check("pass", source);
  else if (entry.evidence === "ambiguous" || entry.evidence === "unresolved") check("unknown", `${entry.evidence}: ${source}`);
  else check(set.length ? "pass" : "fail", set.length ? `${id} is set in ${list(set)}` : `Has a source in atomicunit.json, but ${id} is never set`);
  if (manifest && LISTS[d]) {
    const inCode = [...ids(id)];
    const listed = Array.isArray(manifest[LISTS[d]]) ? manifest[LISTS[d]] : [];
    const missing = inCode.filter((f) => !listed.includes(f));
    const gone = listed.filter((f) => !inCode.includes(f));
    if (inCode.length || listed.length) add(`inventory:${LISTS[d]}`, missing.length ? "fail" : gone.length ? "unknown" : "pass", missing.length ? `In code but not in atomicunit.json: ${list(missing)}` : gone.length ? `Listed but not found as text in code: ${list(gone)}` : `${listed.length} in atomicunit.json match the code`);
  }
}

// Names, where the policy asks for them. A missing customer or user name never holds back a cost, so it isn't a failure.
for (const [d, field] of [["customer", "accountName"], ["user", "userName"]]) {
  const given = mentions(field).filter((f) => contexts.includes(f));
  if (mode(d) === "named" && setters(DIMENSIONS[d]).length) add(`names:${d}`, given.length ? "pass" : "unknown", given.length ? `${field} is passed in ${list(given)}` : `${field} isn't passed, so ids are shown until the owner types a name. Say why in the final report`);
  else if (valid && mode(d) !== "named" && given.length) add(`names:${d}`, "unknown", `The policy doesn't send ${d} names, but ${list(given)} passes ${field}. The SDK leaves it out; the code can go`);
}
for (const [d, option, other] of [["feature", "featureNames"], ["agent", "agentNames", "agentName"]]) {
  if (mode(d) !== "named") continue;
  const used = [...ids(DIMENSIONS[d])];
  const covered = namedIn(option);
  const missing = covered ? used.filter((x) => !covered.has(x)) : used;
  const readable = covered || !mentions(option).length;
  if (used.length) add(`names:${d}`, !missing.length ? "pass" : readable ? "fail" : "unknown", !missing.length ? `${option} covers all ${used.length} in the code` : readable ? `No name in ${option} for ${list(missing)}` : `${option} isn't written out as text, so this script can't tell whether it covers ${list(missing)}`);
  else if (other && setters(DIMENSIONS[d]).length) add(`names:${d}`, mentions(other).length ? "pass" : "unknown", mentions(other).length ? `${other} is passed in ${list(mentions(other))}` : `Neither ${option} nor ${other} is in the code`);
}

// Anonymous ids. Without the secret the SDK leaves them out, so costs arrive without them.
const anonymous = tracked.filter((d) => mode(d) === "anonymous");
// Records with the app's own ids need it too, unless customers and users are both named.
const ownIds = !(mode("customer") === "named" && mode("user") === "named") && app.some((s) => /\b(sourceId|eventId|executionId)\s*:/.test(s.code)) ? app.filter((s) => /\b(sourceId|eventId|executionId)\s*:/.test(s.code)).map((s) => s.file) : [];
if (anonymous.length || ownIds.length || (module && /\bidSecret\b/.test(module.code))) {
  const inEnv = envFiles.find((f) => /^\s*(export\s+)?ATOMICUNIT_ID_SECRET\s*=\s*["']?[^\s"']{32}/m.test(read(path.join(dir, f))));
  const set = (process.env.ATOMICUNIT_ID_SECRET?.trim().length ?? 0) >= 32;
  add("id_secret_present", set || inEnv ? "pass" : "unknown", set ? "ATOMICUNIT_ID_SECRET is set" : inEnv ? `ATOMICUNIT_ID_SECRET is in ${inEnv}` : `ATOMICUNIT_ID_SECRET isn't set here, or is shorter than 32 characters. ${anonymous.length ? `Without it, ${list(anonymous)} ids are left out` : ownIds.length ? `Without it, records with the app's own ids are left out (${ownIds.slice(0, 3).join(", ")})` : "Without it, customer and user ids are left out"}`);
  if (module && /\bopaqueIds\b/.test(module.code)) add("opaque_ids_removed", "fail", "opaqueIds has no effect. Remove it: anonymous ids need ATOMICUNIT_ID_SECRET, also if they are random");
}

const jobs = app.filter((s) => /(^|\/)(cron|jobs?|workers?|queues?)(\/|\.)/i.test(s.file)).map((s) => s.file);
if (jobs.length && tracked.length) {
  const bare = jobs.filter((f) => !contexts.includes(f));
  add("background_jobs", bare.length ? "unknown" : "pass", bare.length ? `These jobs set no context: ${list(bare, 3)}. Check whether they cost money` : `All ${jobs.length} job files set their own context`);
}

if (manifest) {
  const known = JSON.stringify(manifest.services ?? {}) + JSON.stringify(manifest.unsupported ?? []);
  const short = (p) => p.replace(/^@/, "").split("/")[0].replace(/-?(hq|ai|js|database|labs)$/, "");
  const listed = (p) => {
    const id = serviceOfPackage(p)?.id;
    return (id && Object.hasOwn(manifest.services ?? {}, id)) || known.includes(p) || known.toLowerCase().includes(p === "@anthropic-ai/sdk" ? "anthropic" : short(p));
  };
  const unreviewed = [...new Set([...BILLABLE, ...Object.keys(TESTED)])].filter((p) => deps[p] && !listed(p));
  add("inventory:services", unreviewed.length ? "fail" : "pass", unreviewed.length ? `Paid services not reviewed: ${list(unreviewed)}. Instrument them as references/services.md says, or list them in atomicunit.json with a reason` : `Every paid package this script knows is listed${SERVICE_LIST ? "" : ". The service list wasn't found next to this script, so it knows only a few"}. It doesn't know all of them`);
  // Services billed as a plan need nothing in code, but the owner has to enter their bills as fixed costs.
  const plans = [...new Set(SERVICES.filter((s) => s.record === "fixed" && s.packages.some((p) => deps[p]) && !Object.hasOwn(manifest.services ?? {}, s.id)).map((s) => s.name))];
  if (plans.length) add("inventory:fixed_costs", "unknown", `${list(plans)} ${plans.length === 1 ? "is" : "are"} billed as a plan, not per call. Ask the owner to enter ${plans.length === 1 ? "its bill" : "their bills"} under Fixed costs in AtomicUnit, and list ${plans.length === 1 ? "it" : "them"} in atomicunit.json as "fixed cost"`);
}

// Ids and metrics for services on the list, so every app records a service the same way.
if (SERVICES.length) {
  const norm = (s) => s.toLowerCase().replace(/^@/, "").replace(/[^a-z0-9]/g, "");
  const ids = new Set(SERVICES.map((s) => s.id));
  const wrong = [];
  const metrics = [];
  for (const s of app.filter((f) => /\brecord(Usage|Cost)\s*\(/.test(f.code))) {
    const providers = [...s.code.matchAll(/\bprovider\s*:\s*["'`]([^"'`$]+)["'`]/g)].map((m) => m[1]);
    for (const p of providers.filter((p) => !ids.has(p))) {
      const meant = SERVICES.find((x) => [x.id, x.name, ...x.packages.map((pk) => pk.replace(/^@/, "").split("/")[0].replace(/-?(hq|ai|js|sdk|database|labs)$/, ""))].some((n) => norm(n) === norm(p)));
      if (meant) wrong.push(`"${p}" in ${s.file} (use "${meant.id}")`);
    }
    // Only where every service in the file is on the list, so a metric can't belong to one it doesn't know.
    const known = providers.map((p) => SERVICES.find((x) => x.id === p && x.usage));
    if (!known.length || known.some((k) => !k)) continue;
    const allowed = new Set(known.flatMap((k) => k.usage.map((u) => u.metric)));
    for (const m of [...s.code.matchAll(/\bmetric\s*:\s*["'`]([a-z0-9_]+)["'`]/g)].map((m) => m[1]).filter((m) => !allowed.has(m))) metrics.push(`${m} in ${s.file}`);
  }
  add("services:ids", wrong.length ? "fail" : "pass", wrong.length ? `Services recorded under another id than AtomicUnit's list: ${list(wrong, 3)}` : "Services on AtomicUnit's list are recorded under its ids");
  if (metrics.length) add("services:metrics", "unknown", `Metrics that aren't on AtomicUnit's list for that service: ${list(metrics, 3)}. Use the list's names, or explain why this one is needed`);
}

const notes = ["AGENTS.md", "CLAUDE.md"].filter((f) => /atomicunit/i.test(read(path.join(dir, f))));
const rules = existsSync(path.join(dir, ".cursor/rules")) ? readdirSync(path.join(dir, ".cursor/rules")).filter((f) => /atomicunit/i.test(read(path.join(dir, ".cursor/rules", f)))) : [];
add("project_instructions", notes.length || rules.length ? "pass" : "fail", notes.length || rules.length ? `In ${list([...notes, ...rules])}` : "No AtomicUnit section in AGENTS.md, CLAUDE.md or .cursor/rules");

// --- Behavior of the SDK installed in this app, with no network ------------------------------------------------
const FAKE = "atomicunit_test_validatorvalidatorvalidatorvalidator1";
let createAtomicUnit;
let defaultEndpoint = null;
if (sdk) {
  try {
    ({ createAtomicUnit } = await import(pathToFileURL(path.join(sdk.path, "dist/index.js")).href));
    defaultEndpoint = (await import(pathToFileURL(path.join(sdk.path, "dist/version.js")).href)).DEFAULT_ENDPOINT;
  } catch (err) {
    add("sdk_loads", "fail", `The installed SDK could not be loaded: ${err.message}`);
  }
}
const trial = async (id, fn) => {
  if (!createAtomicUnit) return add(id, "skipped", "a recent enough SDK isn't installed");
  try {
    add(id, "pass", await fn());
  } catch (err) {
    add(id, "fail", err.message);
  }
};
const expect = (ok, message) => {
  if (!ok) throw new Error(message);
};
const ALL = { revision: 1, customer: "named", user: "named", feature: "named", agent: "named", activity: "named" };
const capture = (options = {}) => {
  const sent = [];
  const atomicunit = createAtomicUnit({ policy: ALL, ingestionKey: FAKE, endpoint: "https://validator.invalid", enabled: true, silent: true, fetch: async (_u, init) => (sent.push(...JSON.parse(init.body).events), Response.json({ results: [] })), ...options });
  return { atomicunit, sent };
};
// The trials use their own key and address; the app's settings must not interfere.
const mine = Object.entries(process.env).filter(([k]) => /^ATOMICUNIT_/.test(k));
for (const [k] of mine) delete process.env[k];
const fakeAnthropic = () => ({ baseURL: "https://api.anthropic.com", messages: { create: async () => ({ model: "claude-opus-5-5", content: [{ type: "text", text: "SECRET-ANSWER" }], usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 } }) } });
const fakeOpenAI = () => ({ baseURL: "https://api.openai.com/v1", chat: { completions: { create: async () => ({ model: "gpt-6-sol", usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } } }) } } });

await trial("behavior:isolation", async () => {
  const { atomicunit, sent } = capture();
  await Promise.all(Array.from({ length: 50 }, (_, i) => atomicunit.withContext({ accountId: `a${i}`, userId: `u${i}` }, async () => {
    await new Promise((r) => setTimeout(r, Math.random() * 10));
    atomicunit.recordUsage({ provider: "check", modelId: `m${i}`, usage: [{ metric: "calls", quantity: 1 }] });
  })));
  await atomicunit.flush();
  expect(sent.length === 50 && sent.every((e) => e.account_id === `a${e.model_id.slice(1)}` && e.user_id === `u${e.model_id.slice(1)}`), "Concurrent requests mixed up their ids");
  return "50 concurrent requests kept their own customer and user";
});
await trial("behavior:two_providers", async () => {
  const { atomicunit, sent } = capture();
  const a = atomicunit.wrapAnthropic(atomicunit.wrapAnthropic(fakeAnthropic()));
  const o = atomicunit.wrapOpenAI(fakeOpenAI());
  await atomicunit.withActivity({ featureId: "check", activityId: "check" }, async () => {
    await a.messages.create({ model: "claude-opus-5-5", messages: "SECRET-PROMPT" });
    await o.chat.completions.create({ model: "gpt-6-sol", messages: "SECRET-PROMPT" });
  });
  await atomicunit.flush();
  const usage = sent.filter((e) => e.event_type === "usage");
  expect(usage.length === 2, `Expected 2 costs, got ${usage.length}`);
  expect(new Set(sent.map((e) => e.execution_id)).size === 1, "The two calls weren't in one execution");
  const uncached = usage.map((e) => e.usage.find((u) => u.metric === "input_uncached_tokens").quantity);
  expect(uncached[0] === 100 && uncached[1] === 60, "Cached tokens were counted twice");
  expect(!JSON.stringify(sent).includes("SECRET"), "Content was included in what is sent");
  return "Two providers joined one execution, each counted once, with no prompt or answer text";
});
await trial("behavior:names", async () => {
  const { atomicunit, sent } = capture({ featureNames: { check: "Example feature" }, agentNames: { checker: "Example agent" } });
  for (let i = 0; i < 2; i++) atomicunit.withContext({ accountId: "a1", accountName: "Example Firm", userId: "u1", userName: "person@example.com", featureId: "check", agentId: "checker" }, () => atomicunit.recordUsage({ provider: "check", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] }));
  await atomicunit.flush();
  const names = sent.filter((e) => e.event_type === "name").map((e) => `${e.kind} ${e.subject_id}=${e.name}`);
  expect(names.sort().join() === "account a1=Example Firm,agent checker=Example agent,feature check=Example feature", "The names weren't each sent exactly once");
  expect(!JSON.stringify(sent).includes("@"), "An email address was sent");
  return "Names are each sent once, apart from costs, and an email address is refused";
});
/** Everything an app can say about one call, with a recognizable value for each dimension. */
const say = { accountId: "CUSTOMER-id", accountName: "CUSTOMER name", userId: "USER-id", userName: "USER name", featureId: "FEATURE-id", agentId: "AGENT-id", agentName: "AGENT name", activityId: "ACTIVITY-id" };
const SECRET = "validator".repeat(5);
const sentUnder = async (p) => {
  // As in an app: a charge with an id of its own needs the secret, unless customers and users are named.
  const { atomicunit, sent } = capture({ policy: p, ...(p?.customer === "named" && p.user === "named" ? {} : { idSecret: SECRET }), featureNames: { "FEATURE-id": "FEATURE name" } });
  await atomicunit.withActivity(say, async () => {
    await atomicunit.wrapAnthropic(fakeAnthropic()).messages.create({});
    await atomicunit.withActivity({ activityId: "ACTIVITY-2" }, async () => atomicunit.recordCost({ provider: "check", amount: "1", currency: "USD", sourceId: "c1" }));
  });
  const job = JSON.stringify(atomicunit.serializeContext());
  await atomicunit.flush();
  expect(sent.filter((e) => e.event_type === "usage" || e.event_type === "cost").length === 2, "Costs were lost");
  return JSON.stringify(sent) + job;
};
await trial("behavior:policy", async () => {
  const p = valid ? policy : { ...ALL, customer: "disabled", user: "disabled", feature: "disabled", agent: "disabled", activity: "disabled" };
  const out = await sentUnder(p);
  for (const d of Object.keys(DIMENSIONS)) {
    const [id, name] = [out.includes(`${d.toUpperCase()}-`), out.includes(`${d.toUpperCase()} name`)];
    // With a secret, a named customer or user has a code for an id too.
    if (p[d] === "named") expect(id || (d === "customer" && /"account_id":"p_/.test(out)) || (d === "user" && /"user_id":"p_/.test(out)), `The ${d} id wasn't sent`);
    else expect(!id && !name, `The policy has ${d} ${p[d]}, but a readable id or a name was sent`);
  }
  return valid ? "With this app's policy, only what it allows was sent, and both costs arrived" : "Without a valid policy, only total costs were sent";
});
await trial("behavior:anonymous_ids", async () => {
  const p = { ...ALL, customer: "anonymous", user: "anonymous" };
  const random = "0b5c2a52-4f0c-4b8e-9d0a-2f1f3f0f6c11";
  const run = async (options) => {
    const { atomicunit, sent } = capture({ policy: p, ...options });
    atomicunit.withContext({ accountId: "4915112345678900", userId: random }, () => {
      atomicunit.recordUsage({ provider: "check", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
      atomicunit.recordCost({ provider: "check", amount: "1", currency: "USD", sourceId: "inv_4915112345678900" });
    });
    await atomicunit.flush();
    return sent;
  };
  const [without, withSecret] = [await run({}), await run({ idSecret: SECRET })];
  expect(!/4915112345678900|0b5c2a52/.test(JSON.stringify([without, withSecret])), "One of the app's own ids was sent");
  // Without a secret the charge is left out, because its own id could say whose it is. The call is kept.
  expect(without.length === 1 && without[0].account_id === undefined && withSecret.length === 2 && withSecret.every((e) => /^p_/.test(e.account_id) && /^p_/.test(e.user_id)), "The ids weren't left out without a secret, or weren't replaced with one");
  return "Anonymous ids are replaced using a secret, and left out without one, even if they look random";
});
await trial("behavior:no_policy", async () => {
  const out = await sentUnder(undefined);
  expect(!/(CUSTOMER|USER|FEATURE|AGENT|ACTIVITY)[- ]/.test(out), "Something besides costs was sent without a policy");
  return "If the policy is lost, costs are still sent, and nothing else";
});
await trial("behavior:fails_open", async () => {
  const { atomicunit } = capture({ timeoutMs: 50, fetch: async () => { throw new TypeError("down"); } });
  const client = atomicunit.wrapAnthropic(fakeAnthropic());
  const answer = await atomicunit.withActivity({ activityId: "check" }, () => client.messages.create({}));
  await atomicunit.flush();
  expect(answer.model === "claude-opus-5-5", "The provider's answer was changed");
  expect(atomicunit.diagnostics().dropped > 0, "Lost events weren't reported");
  return "Provider calls work with AtomicUnit unreachable, and the loss is reported";
});
await trial("behavior:dry_run", async () => {
  const { atomicunit, sent } = capture({ dryRun: true });
  const print = console.warn;
  const shown = [];
  console.warn = (text) => shown.push(text);
  try {
    atomicunit.recordUsage({ provider: "check", modelId: "m", usage: [{ metric: "calls", quantity: 1 }] });
    await atomicunit.flush();
  } finally {
    console.warn = print;
  }
  expect(!sent.length, "The dry run sent something");
  expect(shown.length === 1 && shown[0].includes('"provider": "check"') && !shown[0].includes(FAKE), "The dry run didn't show the request, or showed the key");
  return "A dry run shows the request without the key, and sends nothing";
});
await trial("behavior:off_switch", async () => {
  const client = fakeAnthropic();
  const before = client.messages.create;
  const { atomicunit } = capture({ enabled: false });
  expect(atomicunit.wrapAnthropic(client).messages.create === before, "The client was changed while switched off");
  return "When switched off, provider clients are left as they were";
});
Object.assign(process.env, Object.fromEntries(mine));

// --- A real round trip, only when asked for --------------------------------------------------------------------
/** As in the SDK. Parsed, because http://localhost:80@example.com looks local and isn't. */
function isSafeEndpoint(value) {
  try {
    const u = new URL(value);
    if (u.username || u.password) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}
const endpoint = (setting("ENDPOINT") || defaultEndpoint || "").replace(/\/+$/, "");
if (!flag("--send-test-event")) add("test_event", "skipped", "Run again with --send-test-event once the owner has added the key");
else if (!key) add("test_event", "unknown", "The ingestion key isn't set in this process. Use: node --env-file=.env.local …");
else if (!endpoint) add("test_event", "unknown", "ATOMICUNIT_ENDPOINT isn't set");
else if (!isSafeEndpoint(endpoint)) add("test_event", "fail", "ATOMICUNIT_ENDPOINT must be an https:// address without a user name in it");
else {
  const environment = /^atomicunit_live_/.test(key) ? "production" : "test";
  const run = `validator_${randomUUID()}`;
  const usage = (model_id) => ({
    schema_version: 1, event_id: `${run}_${model_id.length}`, occurred_at: new Date().toISOString(), environment, event_type: "usage",
    // Marks these as test events, so they are never counted as costs, with a test key or a normal one. No customer, user or feature, whatever the policy.
    operation: "atomicunit_validator", execution_id: run, provider: "anthropic", model_id, usage: [{ metric: "input_uncached_tokens", quantity: 12_000 }, { metric: "output_tokens", quantity: 2_500 }], conditions: { platform: "first_party" },
  });
  const known = usage("claude-sonnet-4-6");
  const post = async (events) => {
    const res = await fetch(`${endpoint}/api/v1/events`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ events }), redirect: "error", signal: AbortSignal.timeout(10_000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`AtomicUnit answered ${res.status}: ${body.error?.message ?? "no details"}`);
    return body;
  };
  try {
    const first = await post([known, usage("atomicunit-validator-unknown-model")]);
    const [a, b] = first.results;
    add("test_event", a.status === "accepted" ? "pass" : "fail", a.status === "accepted" ? `Accepted in the ${first.environment} environment, as run ${run}` : `${a.code}: ${a.message}`);
    // 12,000 × $3 + 2,500 × $15 per million, the list price when this version was released.
    const right = a.receipt?.amount_usd === "0.0735";
    add("test_event_price", right ? "pass" : a.receipt?.pricing === "priced" ? "unknown" : "fail", right ? "Priced at $0.0735, as expected" : `Expected $0.0735, got ${a.receipt?.amount_usd ?? "nothing"} (${a.receipt?.pricing ?? "no receipt"}). The price may have changed since this version`);
    add("unknown_model", b.receipt?.pricing === "unpriced" ? "pass" : "fail", b.receipt?.pricing === "unpriced" ? "A model without a price is reported as not priced, not as free" : `Got ${b.receipt?.pricing}`);
    const again = await post([known]);
    add("resend_counted_once", again.duplicates === 1 ? "pass" : "fail", again.duplicates === 1 ? "Sending the same event again didn't add a cost" : "The repeated event was counted again");
    add("shown_in_dashboard", "unknown", "The key can't read data back. The owner should see \"Connection tested\" on the AtomicUnit setup page. Test events are left out of costs");
  } catch (err) {
    add("test_event", "fail", err.name === "TimeoutError" ? "AtomicUnit didn't answer within 10 seconds" : err.message === "fetch failed" ? `Couldn't connect to ${endpoint}` : err.message);
  }
}

// --- Report ----------------------------------------------------------------------------------------------------
const count = (s) => results.filter((r) => r.status === s).length;
const totals = { pass: count("pass"), fail: count("fail"), unknown: count("unknown"), skipped: count("skipped") };
if (flag("--json")) console.log(JSON.stringify({ validator: "0.9.13", dir, totals, results }, null, 2));
else {
  for (const r of results) console.log(`${r.status.padEnd(8)} ${r.id}: ${r.evidence}`);
  console.log(`\n${totals.pass} passed, ${totals.fail} failed, ${totals.unknown} unknown, ${totals.skipped} skipped.`);
  if (totals.unknown) console.log("Unknown means this script can't tell. Check those by hand.");
}
process.exitCode = totals.fail ? 1 : 0;
