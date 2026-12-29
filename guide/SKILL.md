---
name: atomicunit
description: Add, change, audit or repair AtomicUnit, AI and software observation, in a server-side TypeScript or Node.js app, or over HTTP in Python and other languages, so the owner sees what the app's AI and other paid services do, who it is for and what it costs, in as much or as little detail as they chose. Use when asked to integrate AtomicUnit, to observe or track AI usage or costs with it, when adding a feature, agent or provider that costs money to an app that uses @atomicunit/sdk, or when changing its reporting policy.
license: FSL-1.1-MIT
compatibility: Node.js 22 or later, server side only. Works with Next.js on the Node runtime, and on Cloudflare Workers with nodejs_compat. Other languages report over HTTP.
metadata:
  version: "0.9.13"
---

# AtomicUnit integration guide

AtomicUnit is AI and software observation: it shows the owner what their app's AI and other paid services do, which customer, feature or agent it was for, and what it costs. You install a small SDK; the app keeps calling its providers directly, with its own keys. AtomicUnit receives counts and, only where the owner's reporting policy allows it, ids and names. Never content.

It observes use and cost. It doesn't collect logs, errors, traces or response times, so leave any tool the app has for those as it is.

You find out who the app's customers and users are, and what its features, agents and activities are, by reading the code. The owner doesn't map anything.

| File | Read it for |
|---|---|
| `references/discovery.md` | Finding customers, users, features, agents and activities |
| `references/attribution.md` | Setting context, anonymous ids, names |
| `references/sdk.md` | Every method and option, and what is sent |
| `references/providers.md` | What the adapters cover, and what they don't |
| `references/services.md` | Other paid services: the id, method and metric names to record each one under (also as `services.json`) |
| `references/http.md` | Apps that aren't Node.js: reporting over HTTP, with a Python module in `examples/atomicunit_http.py` |
| `references/security.md` | What must never be sent or printed |
| `examples/nextjs.md` | Next.js routes, server actions and Vercel |
| `examples/background-jobs.md` | Cron, queues and workers |

## Rules

1. Never read, print or ask for secret values. Check only whether a variable is set.
2. Don't change what the app does: prompts, models, retries, streaming, error handling and return values stay the same. Add no database query just to find an id or a name.
3. Never invent an identity, a price or a result. Unknown is a correct answer; a guess is not.
4. Use only the methods in `references/sdk.md`.
5. Don't make requests that cost money, commit, or deploy without the owner's approval.
6. Apply exactly the policy you were given. Send nothing about a dimension that is `disabled`.
7. If something is already done, leave it. Running this guide twice must change nothing the second time.
8. Stop only processes you started, by their process id. Never by name, as in `pkill -f next-server` or `killall node`: that also stops the owner's other programs.

## The policy

You were given one, like this:

```ts
policy: { revision: 1, customer: "anonymous", user: "anonymous", feature: "named", agent: "named", activity: "named" }
```

| Mode | What you do |
|---|---|
| `named` | Set the id and a name |
| `anonymous` | Set the id; the SDK replaces it with a code. That needs `ATOMICUNIT_ID_SECRET`: see "Anonymous ids" in `references/attribution.md`. No name |
| `disabled` | Nothing. Don't look for it and don't set it |

If all five are `disabled`, the job is small: install, create the client, wrap the provider clients, record other paid services, end scripts with `flush`, test. Skip discovery and context.

If you weren't given a policy, ask the owner to copy the instruction from the Setup page again. Don't choose one for them.

## Which job is this?

- **Integrate:** do all the steps. If the app isn't Node.js, follow `references/http.md`, which says what is different.
- **Change the policy or upgrade:** see below.
- **Audit or repair:** see below.

## 1. Inspect

Find, without opening `.env` files:

- the framework, Node version, package manager, tests and hosting;
- where provider clients are created (`new Anthropic(`, `new OpenAI(`, the packages under "Measured with `wrap`" in `references/services.md`, models of the Vercel AI SDK, package `ai`, of LangChain, `new ChatOpenAI(` and `new ChatAnthropic(`, and `query` of `@anthropic-ai/claude-agent-sdk`), and any wrapper or test double around them;
- other paid services: search, email, SMS, storage, scraping, vector databases, hosting. Look each one up in `references/services.md`;
- the same services called without a package, with `fetch` or another HTTP client: search the code for the `hosts` in `services.json`. The SDK can't measure those by itself, so record them by hand;
- cron jobs, queues and workers;
- any existing use of `@atomicunit/sdk`. If there is some, this isn't a new integration.

Leave uncommitted work alone. If the repository is on its main branch, offer to work on a new one, so the owner can review the whole change before it goes anywhere.

## 2. Discover

For each dimension that isn't `disabled`, work out what it is in this app and where the id comes from. Follow `references/discovery.md`.

Don't ask the owner to confirm what the code shows. Ask one short question only if two different things could be the paying customer. If the owner isn't there to answer, leave the customer out, finish everything else, and report it.

## 3. Install

Install the exact version you were given. Create one server-only module, for example `lib/atomicunit.ts`:

```ts
import "server-only"; // only if the app already uses this package
import { after } from "next/server";
import { createAtomicUnit } from "@atomicunit/sdk";

// AtomicUnit: measures what this app's AI and other paid services use and cost. Never sends prompts or answers.
// What is tracked, and where: atomicunit.json. The policy is the owner's choice, made in AtomicUnit.
export const atomicunit = createAtomicUnit({
  policy: { revision: 1, customer: "anonymous", user: "anonymous", feature: "named", agent: "named", activity: "named" },
  background: after,
  featureNames: { insights: "Insights", weekly_brief: "Weekly brief" }, // only if feature is named
  agentNames: { research: "Research agent" }, // only if agent is named and the app has agents
});
```

Copy the policy in as it was given, as plain text, not from a variable. Without a complete policy the SDK sends only total costs.

Outside Next.js, leave out `background` and `after`. Cloudflare Workers, such as a TanStack Start app made with Lovable, need nothing more: the SDK finds `waitUntil` itself. They do need the `nodejs_compat` flag and a compatibility date from April 2025 on, and the settings as secrets of the Worker; don't change the date or add the flag without the owner's approval. On other serverless hosts, pass a function that keeps the process alive until its task finishes, or `await atomicunit.flush()` before responding.

Add to `.env.example`, with no value for the key:

```
ATOMICUNIT_INGESTION_KEY=
ATOMICUNIT_ID_SECRET=
```

The second if something is `anonymous`, or if the app records costs or usage with its own ids (`sourceId`, `eventId`) and customers and users aren't both `named`. Add `ATOMICUNIT_ENDPOINT` only if you were given an address for it. Without it the SDK uses `https://www.atomicunit.io`.

## 4. Instrument

Wrap each provider client where it is created. This covers `create`, `parse`, `stream` and tool runners, and is all that total costs need:

```ts
// AtomicUnit: measures usage and cost. Use these clients for every call; one made without them isn't measured.
const anthropic = atomicunit.wrapAnthropic(new Anthropic());
const openai = atomicunit.wrapOpenAI(new OpenAI());
const groq = atomicunit.wrap("groq", new Groq()); // and 42 more services
const google = atomicunit.wrapAISDK(createGoogleGenerativeAI()); // a provider of the Vercel AI SDK
```

**Comments.** Someone who doesn't know AtomicUnit must be able to see why this code is there, and what is lost without it. Put the two lines of step 3 above the client module's `createAtomicUnit`, and one line where clients are wrapped, once for clients created together. Elsewhere comment only what the code doesn't show, such as why a customer is `null`. Don't comment every changed line, follow the project's own style and language, and leave the comments it already has. If a comment already says this, don't add another.

`wrap` takes the service's id and its official client. `references/services.md` has the services, their ids, the calls measured, and those that aren't: other AI models, speech, search and scraping, vector databases, email, text messages, maps, translation and documents. Never also record a wrapped call by hand: it would count twice. If the app already records one of these by hand, replace that with `wrap`, or leave it as it is; never both.

OpenRouter, DeepSeek, xAI, Fireworks, Together AI, Perplexity and Cerebras are often called with the `openai` package pointed at their address (`baseURL`). Wrap such a client with the service it really calls, `wrap("deepseek", new OpenAI({ baseURL, apiKey }))`, not with `wrapOpenAI`.

**Vercel AI SDK.** It calls providers with its own code, so wrapping their official clients doesn't reach it. Wrap each provider once, where it is imported or created, and use what `wrapAISDK` returns everywhere instead. It returns a stand-in and leaves the original as it is:

```ts
import { openai as bare } from "@ai-sdk/openai";
export const openai = atomicunit.wrapAISDK(bare);
// generateText({ model: openai("gpt-5.5"), … }) as before
```

A model named as text, such as `model: "openai/gpt-5.5"`, goes through the AI Gateway. To measure those, set `globalThis.AI_SDK_DEFAULT_PROVIDER = atomicunit.wrapAISDK(gateway)` once at startup, with `gateway` from `ai`; if the app already sets another default, wrap that one. If the app uses middleware that caches answers, wrap the provider underneath it, not the result, or cached answers are counted as paid. If the app already records the token counts of the AI SDK by hand, replace that in the same change.

**Claude Agent SDK.** It runs Claude Code as a program of its own, so a wrapped Anthropic client sees none of its calls. Wrap its function once and import it from there everywhere:

```ts
import { query as bare } from "@anthropic-ai/claude-agent-sdk";
export const query = atomicunit.wrapClaudeAgent(bare);
```

Each `query()` call belongs to the context it is made in. Don't also record `total_cost_usd`: it is an estimate, and in a resumed session it includes what was spent before.

**LangChain.** It makes clients of its own, so wrap each model where it is created: `atomicunit.wrapLangChain(new ChatOpenAI({ model }))`, and the same for `ChatAnthropic` and `OpenAIEmbeddings`. What `bindTools()` and agents make from it is measured too. A `ChatOpenAI` pointed at another service needs its id: `wrapLangChain(model, { service: "openrouter" })`. A model given as text (`initChatModel`, `createAgent({ model: "openai:…" })`) isn't measured: create it instead.

**OpenAI Agents SDK and Mastra.** Give the first a wrapped client at startup, `setDefaultOpenAIClient(atomicunit.wrapOpenAI(new OpenAI()))`, and Mastra's agents a model of an AI SDK provider wrapped with `wrapAISDK`.

For Tavily, credits are only in the answer if the call sets `includeUsage: true`. Suggest it to the owner: it adds one field to the answer. Without it the call shows as not measured.

For other services, and for calls `wrap` doesn't show at all, follow `references/services.md`: it gives each one's id, whether to use `recordUsage` or `recordCost`, and the metric names, so every app records it the same way. A service it doesn't list: use `recordUsage` when you know the quantity, or `recordCost` when the service tells you the price, under a short lowercase id. Never estimate tokens from text.

Then, for the dimensions that are tracked, set context where the app already knows who is asking, and name the work:

```ts
return atomicunit.withContext({ accountId: firm.id, userId: user.id }, () =>
  atomicunit.withActivity({ featureId: "insights", activityId: "generate_insight" }, () => generateInsight(input)),
);
```

Don't add context at every call: it is inherited by everything awaited inside. Where a dimension has no meaning, such as the user of a nightly job, pass `null`. Where it should exist but can't be found, leave it out: AtomicUnit then shows it as missing, so it can be repaired.

Work that leaves the process loses its context. Carry it as shown in `examples/background-jobs.md`.

## 5. What needs no code

- **Fixed costs**, such as hosting, a database or another monthly plan, aren't charged per call. Add nothing for them. List each one in `atomicunit.json` as `"fixed cost"`, and tell the owner which ones you found, so they can enter the bills under Fixed costs in AtomicUnit.
- **Payments from the app's customers** aren't observed. Don't touch payment code. If the app already calls `recordRevenue`, leave it as it is.

## 6. Test

Write the manifest and project instructions first (step 8): the validator compares them with the code. Run the app's own tests. Then, from the app's folder:

```
node node_modules/@atomicunit/sdk/validate-integration.mjs
```

It checks versions, the policy, key handling, wrapped clients and the SDK's behavior in this app, without network requests. Fix every `fail`. Explain each `unknown`.

If customers or users are tracked and the app has a place for such tests, add one showing that two concurrent requests from different users keep their own ids.

## 7. Verify

**Start every process you changed once**, not only the web app: each worker, cron script and command, the way the app starts it. Tests and a build don't load them, so a wrong import there only shows in production. Use a one-time option such as `--once` if there is one, with imitation services, `ATOMICUNIT_DRY_RUN=1` and no real jobs waiting. If one can't be started safely, say so in the report instead of calling it verified.

Show the owner what would be sent before anything is. This needs no key and sends nothing to AtomicUnit:

```
ATOMICUNIT_DRY_RUN=1 <the command that runs the app or a script>
```

Exercise a path that is free, or that the owner approves: the app's own provider calls are still real. A script must end with `await atomicunit.flush()`, or it exits before anything is printed. Put one printed request in your report. Set the variable only for that command, never where the app is deployed: while it is on, no costs are recorded.

When the owner has added the key:

```
node --env-file=.env.local node_modules/@atomicunit/sdk/validate-integration.mjs --send-test-event
```

This sends one known, clearly marked event and checks how it was received and priced. With any key it is free, and left out of the costs and the fee. Then exercise a real path in the app if that is free or approved, and have the owner look at the AtomicUnit setup page.

Report a check as passed only if you saw it pass. If there is no key yet, say verification is waiting for it.

## 8. Maintain

Create or update `atomicunit.json` in the repository root. It says what you found and where, so the next agent doesn't have to look again:

```json
{
  "guide_version": "0.9.13",
  "app": "Acme",
  "policy_revision": 1,
  "client_module": "lib/atomicunit.ts",
  "dimensions": {
    "customer": { "source": "firms.id, from requireSession in lib/session.ts", "evidence": "verified by test" },
    "user": { "source": "users.id, from requireSession in lib/session.ts", "evidence": "verified by test" },
    "feature": { "source": "fixed ids at each entry point", "evidence": "found in code" },
    "agent": { "source": "not applicable: no agents", "evidence": "found in code" },
    "activity": { "source": "fixed ids at each entry point", "evidence": "found in code" }
  },
  "features": ["insights", "weekly_brief"],
  "agents": [],
  "activities": ["generate_insight", "generate_weekly_brief"],
  "entry_points": ["app/api/insights/route.ts", "app/api/cron/brief/route.ts"],
  "services": {
    "anthropic": "adapter",
    "tavily": "adapter",
    "twilio": "recordUsage",
    "supabase": "fixed cost",
    "resend": "not tracked: under $1 a month"
  },
  "unsupported": ["OpenAI background responses"],
  "validate": "node node_modules/@atomicunit/sdk/validate-integration.mjs"
}
```

Include only dimensions the policy tracks, and leave out the lists of those it doesn't. `evidence` is one of `verified by test`, `found in code`, `ambiguous` or `unresolved`; use `verified by test` only for a test you ran. Never put customers' or people's names, ids of real customers, or secrets in this file.

Add one short section to the project's instruction file, keeping everything already there. Use the file the project has; if it has none, create `AGENTS.md`. Claude Code reads `CLAUDE.md`, so if only `AGENTS.md` exists, a `CLAUDE.md` containing `@AGENTS.md` is enough. Leave out the lines about dimensions that are disabled.

```md
## AI and software observation (AtomicUnit)
- Create provider clients through the wrappers in `lib/atomicunit.ts`. Never call a paid service from an unwrapped client. A new paid service needs `wrap`, or else `recordUsage` or `recordCost`, and an entry in `atomicunit.json`.
- The policy in `lib/atomicunit.ts` is the owner's choice, made in AtomicUnit. Don't change it or send anything it doesn't allow.
- Every new entry point sets `withContext` with ids from the verified session; jobs and queues carry it with `serializeContext`. Pass `null` where there is no customer or user; never guess one.
- Every new billable feature, agent or activity reuses an id from `atomicunit.json`, or adds one there. Never rename an id: that splits its history. Named features and agents also get a name in `lib/atomicunit.ts`.
- After changing any of this run `node node_modules/@atomicunit/sdk/validate-integration.mjs`.
```

If the project has a test or CI command, offer to add the validator to it. Don't create CI just for this.

## Change the policy or upgrade

For an app that already uses the SDK. Don't start over.

1. Install the version you were given, if it isn't the one installed.
2. Replace the whole `policy` in the client module with the one you were given. Without a policy the SDK sends only total costs.
3. For each dimension whose mode changed, or that wasn't tracked before:
   - now `disabled`: stop setting it, and remove its names. The SDK already sends nothing about it, so nothing breaks if you miss a place.
   - now `anonymous`: remove its names, and read "Anonymous ids" in `references/attribution.md`.
   - now `named`: add names, as in "Names" in `references/attribution.md`.
   - new: discover it (step 2) and set it (step 4).
4. Keep every existing id exactly as it is. Changing one splits its history. If the code sets `opaqueIds`, remove it, and if something is `anonymous`, set up `ATOMICUNIT_ID_SECRET`: until then those ids are left out, and afterwards they get new codes, so their history starts again. Tell the owner both. Records with the app's own ids need the secret unless customers and users are both `named`. Look for `withActivity` around a database query that is returned rather than awaited, and make the function `async`. `wrap` can replace records made by hand for the services in `references/services.md` and for the Vercel AI SDK. Nothing has to change: hand-made records keep working. If you do replace them, remove the record in the same change, and tell the owner if the model or metric names differ, because the prices they entered are for the old names. Calls the app made to another service with a client wrapped in `wrapOpenAI` move to that service's own id when you change the wrapper: say so, since prices entered under `openai` don't follow.
5. Update `atomicunit.json` and the project instructions. If the instruction file's section is called "Cost tracking (AtomicUnit)", give it the new heading rather than adding a second one. `"expense"` in `atomicunit.json` is now called `"fixed cost"`; both are understood.
6. Run step 6. Tell the owner that the change takes effect when they deploy, and that it doesn't reach back: costs already recorded keep the detail they were recorded with.

The existing key and any address already set keep working. Keep the app's own file and variable names too.

## Audit or repair

1. Run the validator. Compare the code with `atomicunit.json`: new provider clients, entry points, features, agents and jobs since it was written.
2. If you were given a list of costs with something missing, find the code that makes each one. If the request or job knows who it is for, set the context there. If there really is none, pass `null`. If it can't be determined, leave it and report it.
3. Fix only what is wrong. If nothing is, change nothing and say so.

## Final report

Tell the owner, briefly and in plain words:

- what is tracked, in which mode, and what shows it (the evidence);
- which paid services are covered, and which aren't and why, with the fixed costs they can enter themselves;
- what you tested and what happened;
- anything left unresolved;
- one request as the dry run printed it, so they can see what will leave their app;
- what is left for them to do: review the changes, add the key and, for anonymous ids, the secret, deploy.

Don't say everything is tracked because the code looks complete: only costs that arrive prove that.

To undo: set `ATOMICUNIT_DISABLED=1`, which turns the SDK off and leaves every provider call as it was, or revert the changes.
