# SDK reference

`@atomicunit/sdk` 0.9.13. Server only. ES module, usable from CommonJS on Node 22.12 or later.

## createAtomicUnit(options?)

Create one, at module level.

| Option | Default | |
|---|---|---|
| `policy` | none | What may be sent about each dimension, as given by AtomicUnit. Without a complete one, only total costs are sent |
| `idSecret` | `ATOMICUNIT_ID_SECRET` | Needed for anything `anonymous`, and for records with your own ids unless customers and users are both `named`. Stays in the app. See "Anonymous ids" |
| `userIdScope` | `"app"` | `"customer"` if user ids are only unique within a customer |
| `ingestionKey` | `ATOMICUNIT_INGESTION_KEY` | Without one the SDK does nothing |
| `endpoint` | `ATOMICUNIT_ENDPOINT`, then `https://www.atomicunit.io` | Must be https, except on localhost |
| `environment` | from the key | Setting it to something the key isn't for gets events refused |
| `background` | none | Runs delivery after the response. Needed on serverless hosts. Next.js: `after`. Cloudflare Workers: found by itself |
| `releaseId` | none | Added to every event |
| `featureNames` | none | What to call each feature: `{ weekly_brief: "Weekly brief" }` |
| `agentNames` | none | What to call each agent that is fixed in code: `{ research: "Research agent" }` |
| `enabled` | `true` | Or set `ATOMICUNIT_DISABLED=1` |
| `dryRun` | `false` | Or set `ATOMICUNIT_DRY_RUN=1`. Prints each request instead of sending it. See "Dry run" |
| `onDiagnostic` | none | Called with `{ code, message, count? }` when something goes wrong |
| `silent` | `false` | Stops the one-time console warnings |

No method here throws or rejects because of AtomicUnit. Errors from your own functions pass through unchanged, and Node still reports one that nobody handles.

## Wrapping clients

- `wrapAnthropic(client, { platform? })` for `@anthropic-ai/sdk`
- `wrapOpenAI(client, { platform? })` for `openai`
- `wrap(service, client)` for another service's official client, such as `wrap("google", new GoogleGenAI({ apiKey }))`. The service is one of `google`, `groq`, `mistral`, `cohere`, `aws-bedrock`, `deepgram`, `assemblyai`, `elevenlabs`, `tavily`, `exa`, `firecrawl`, `resend`, `sendgrid`, `postmark`, `openrouter`, `together`, `fireworks`, `deepseek`, `xai`, `perplexity`, `cerebras`, `voyage`, `cartesia`, `replicate`, `apify`, `linkup`, `parallel`, `scrapingbee`, `deepl`, `google-maps`, `pinecone`, `turbopuffer`, `twilio`, `telnyx`, `mailgun`, `brevo`, `mailersend`, `aws-ses`, `aws-textract`, `aws-polly`, `browserbase`, `mapbox`, `x`. For a service called with the `openai` package pointed at its address, pass that client. See `services.md`
- `wrapAISDK(provider, { platform? })` for the Vercel AI SDK (`ai` 5 to 7): a provider such as `openai` from `@ai-sdk/openai`, or a single model
- `wrapClaudeAgent(query, { platform? })` for `@anthropic-ai/claude-agent-sdk`: its `query` or `startup` function
- `wrapLangChain(model, { service?, platform? })` for a chat model or embeddings of `@langchain/openai` or `@langchain/anthropic`. `service` is for one pointed at another service with `baseURL`, with an id `wrap` knows

`wrapAnthropic`, `wrapOpenAI`, `wrap` and `wrapLangChain` return the same client or model. `wrapClaudeAgent` returns a stand-in for the function, to use in its place. `wrapAISDK` returns a stand-in for a provider, to use in its place: calls made with the original aren't recorded. Given a single model, it returns that model. Wrapping twice has no effect. If another `createAtomicUnit` already wrapped the client, that one keeps recording and the second reports `already_wrapped`. A client `wrap` doesn't recognize is left as it is and reported as `adapter_unsupported`. A copy made with the client's own `withOptions()` is wrapped as well. If a provider's package answers in a way the SDK can't follow, the call works but isn't recorded, and `call_not_followed` is reported. Anthropic's and OpenAI's list prices apply only when the client talks to the provider's own address. If it goes through an address that passes calls on at list price, set `platform: "first_party"`.

## Context

- `withContext({ accountId?, accountName?, userId?, userName?, featureId?, agentId?, agentName?, releaseId? }, fn)` sets attribution for everything inside `fn`. It records nothing itself.
- `withActivity({ activityId, ...context }, fn)` runs `fn` as one execution. It creates the execution id, and records `completed` or `failed` once, when `fn` finishes. A nested activity gets its own execution, linked to the outer one. Each cost belongs to the innermost. `fn` receives `run`; `run.until(promise)` delays the outcome until a stream read later has ended. Pass an arrow function, not a function of your own that takes arguments. Return a promise, as an `async` function does: a query builder (Drizzle, Knex, Supabase) that runs when awaited is given back untouched, and its outcome isn't recorded. Never `until` one.

Both return what `fn` returns. For a promise, `withActivity` gives back one with the same value or error. Create one AtomicUnit client per app and use it everywhere: a second one applies its own policy to the first one's context, and records nothing for a provider client the first one wrapped. Values are inherited. `null` says there is none. Changing `accountId` drops the inherited `userId`, because that user belongs to the previous customer.

- `accountName`, `userName` and `agentName` can be given wherever the ids can. `agentName` is for agents customers create; it wins over `agentNames`. Names are up to 120 characters, never an email address. Each is sent once, apart from the costs, and only for ids that cause something to be recorded.
- `serializeContext()` returns a small plain object for a queue payload. It holds only ids the policy allows, and no names.
- `runWithContext(saved, fn)` restores it, and applies the worker's own policy to it. Costs join the execution that queued the work. Wrap `fn` in `withActivity` to give the job its own.

## Recording by hand

Context is added automatically and can be overridden on each call. Pass `eventId` to make your own retries safe.

```ts
atomicunit.recordUsage({ provider: "twilio", modelId: "voice-1", usage: [{ metric: "call_minutes", quantity: 3 }] });
atomicunit.recordCost({ provider: "acme-data", amount: "0.04", currency: "USD", sourceId: response.chargeId });
atomicunit.recordDriver({ metric: "compute_seconds", quantity: 12.5 });
atomicunit.recordActivity({ activityId: "import_file", outcome: "completed" });
```

- `recordUsage`: how much was used. The owner adds a price for it in AtomicUnit once; until then it shows as "not priced". Set `status: "unknown"` with `usage: []` if a call happened but its size isn't known.
- `recordCost`: what it cost, in money. Never record the same call with both.
- `recordDriver`: a quantity with no price, used later to share out shared costs.
- `recordActivity`: only for work that can't be wrapped in `withActivity`.
- `recordRevenue`: for payments, which AtomicUnit doesn't show at present. Don't add it. Where an app already calls it, it keeps working.

`sourceId` must be the stable id of that charge. A repeat is counted once.

## Delivery

Events are sent in the background in batches, within a second or so. `await atomicunit.flush()` sends everything queued so far, and waits for that but not for events queued later; use it at the end of scripts and jobs. It waits at most 5 seconds, or `flush({ timeoutMs })`, and reports `flush_timeout` if something is still open then. At most 2,000 events are held in memory (`maxQueueSize`), counting those being sent, in at most 10 requests at once; beyond that new ones are dropped and reported as `queue_full`. Delivery is best effort: a process killed before sending loses what it held. A provider call whose promise nobody awaits isn't recorded. One read with `asResponse()` is recorded as not measured; `withResponse()` is measured. `atomicunit.diagnostics()` returns `{ enabled, dryRun, queued, delivered, dropped, rejected, lastDeliveredAt, lastProblem }`.

## Dry run

`ATOMICUNIT_DRY_RUN=1` prints each request the SDK would make, to the error output, and sends nothing. It needs no key. Everything up to the network call is the same as in real use: the policy, the batches and the body, laid out for reading. Only the key is replaced by a note. The app itself runs as usual, so its own calls to providers are real and cost money.

Like real sending, it happens within a second or so, or at `flush()`. No costs are recorded while it is on, and `diagnostics().enabled` is `false`. `ATOMICUNIT_DISABLED=1` wins over it.

## What is sent

The policy is applied before anything is queued, and again by the service when it arrives.

- Always: an event id (random, or for a batch the provider's id of it), the time, the environment, provider, model id, operation name, quantities, the provider's service tier, speed and region, how many requests a batch had, amounts with currency and source id, and a random execution id that ties costs of one run together. With each batch, the SDK version and the policy.
- For a dimension that is `named` or `anonymous`: `account_id`, `user_id`, `feature_id`, `agent_id` or `activity_id`; or, when there is none, why: `not_applicable`, `invalid_id`, `readable_id` or `no_customer`.
- For a dimension that is `named`: its names, each sent once with its id.
- `parent_execution_id`, which shows what started what, only if both agents and activities are tracked. Whether work completed or failed, only if activities are.
- `release_id`, if you set one.

The service refuses any other field. Every `sourceId`, `eventId` and `executionId` you pass is replaced by a code made with `idSecret`, whatever it looks like, because it could contain somebody's id. The same value always gets the same code, so repeats are still recognized. Without `idSecret` such a record is sent only if customers and users are both `named`, with your id as it is. Otherwise it is left out and reported as `reference_left_out`: a code made without a secret could be undone by trying, and one made up at random would count a repeat twice.

Ids may contain letters, digits and `_ . : | -`, up to 128 characters. Anything else, including an email address, is dropped and the cost is recorded without it.
