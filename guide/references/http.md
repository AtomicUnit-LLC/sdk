# Over HTTP, without the SDK

For apps, or parts of one, that aren't Node.js: Python, PHP, Ruby, Go and others. The app calls its providers as before and, after each paid call, tells AtomicUnit what it used, so the owner can observe it. In a Node.js app use the SDK instead: it measures calls by itself, so none can be forgotten. An app with both uses the SDK in one part and this in the other, never both for the same call.

Over HTTP nothing is wrapped. **A call you don't report doesn't appear anywhere**, so find them all and say which ones you left out.

## The job

Rules, inspecting, discovery and the final report are as in `SKILL.md`; `discovery.md` and the first part of `attribution.md` apply too. Only what follows is different.

1. **Find every paid call.** Provider clients, raw HTTP calls to them, frameworks that call them (LangChain, LlamaIndex, LiteLLM), and other paid services in `services.md`.
2. **Add one small module** that everything goes through. For Python copy `../examples/atomicunit_http.py` into the app as `atomicunit.py` and set `POLICY` to the policy you were given. For another language write one that does what "The module" below says.
3. **Report after each successful call**, next to it, with the provider's usage object exactly as it came and the model the answer names. Two that are easily missed:
   - **OpenAI-style chat streams have no token counts unless the app asks for them.** Add `stream_options={"include_usage": true}` to each such call (see "Streams"), or its cost stays unknown.
   - **A service with no model and no usage object still gets a report**, such as a search, rerank or scraping API, or one that isn't in `services.md`: one `quantities` entry per successful call (see "A service without a model"). Never leave it out because it names no model.
4. **Say why it is there.** Start the module with a comment saying that it reports to AtomicUnit what each paid call used, never prompts or answers, and that `atomicunit.json` lists what is tracked; the Python module needs only that last part added. In each file that reports calls, put one line at the first report: `AtomicUnit: reports what this call used. A call without a report isn't measured.` Otherwise "Comments" in step 4 of `SKILL.md` applies.
5. **Keep it maintained:** write `atomicunit.json` as in step 8 of `SKILL.md`, with `"connection": "http"` and each service as `"http"`, and add the project instructions below. The validator is for Node.js and doesn't check this.

## A call

```
POST https://www.atomicunit.io/api/v1/calls
Authorization: Bearer <ATOMICUNIT_INGESTION_KEY>
Content-Type: application/json
```

```json
{
  "service": "openai",
  "model": "gpt-6-luna",
  "usage": { "prompt_tokens": 1200, "completion_tokens": 80, "prompt_tokens_details": { "cached_tokens": 1024 } },
  "customer": "firm_104",
  "feature": "insights"
}
```

Send one call, or up to 100 as `{"calls": [ … ]}`, at most 256 KB. Server side only. The address doesn't redirect; don't follow a redirect with the key.

| Field | |
|---|---|
| `service` | The id in `services.md`: `openai`, `anthropic`, `google`. The service that was really called and sends the bill |
| `model` | The model the **answer** names, not an alias the app asked for. Needed with `usage` and `quantities` |
| `usage` | The provider's usage object, unchanged. Don't add up, rename or convert anything. Only its counts are read. `null` if the answer had none: the call then shows as not measured |
| `quantities` | For services without a usage object, and for tools charged by the call: `{"credits": 2}`, with the metric names in `services.md`. Can go together with `usage` if they don't count the same thing |
| `cost_usd` | For a service that says what the call cost. Replaces `usage` and `quantities` |
| `service_tier` | If the answer names one outside the usage object, as OpenAI's does (`flex`, `priority`): it changes the price |
| `platform` | `"other"` if an OpenAI or Anthropic model was called through a cloud or gateway. List prices are then not used; the owner adds a price |
| `customer`, `user`, `feature`, `agent`, `activity` | Ids, only for what the policy tracks. `null` if there is none by nature, such as the user of a nightly job. Left out if it can't be found |
| `customer_name`, `user_name`, `feature_name`, `agent_name` | Only for what is `named`. Never an email address |
| `run` | The same id for all calls of one piece of work |
| `id` | Your id for this call. Sent again, it isn't counted again; the first one stays. Send one if you retry |
| `at` | When the call was made, in ISO 8601 with a time zone. Now, if left out. Send it if you queue |

A field that isn't listed refuses the call. Never send prompts, answers or the whole response.

Read by themselves: the usage objects of OpenAI (chat, Responses, embeddings), Anthropic, Gemini and Vertex AI (also as Google's Python package spells them), Amazon Bedrock's Converse, Cohere, and every service that answers in OpenAI's shape. Where OpenRouter, xAI or Perplexity put the cost in their usage object, that is recorded and `quantities` aren't needed.

Not measured: images, speech, transcription and video of AI models, unless you send `quantities` or `cost_usd`.

### A service without a model

Use the product or plan as the model, in a word or two that the bill would recognize, and count what is charged for:

```json
{ "service": "example-rerank", "model": "rerank", "quantities": { "searches": 1 }, "customer": "firm_104", "feature": "insights" }
```

In Python: `track("example-rerank", "rerank", quantities={"searches": 1}, customer=firm_id)`. A service that isn't in `services.md` gets a short id of its own, in small letters, taken from the provider's name or address. This isn't guessing: the count is known, and the owner gives the price in AtomicUnit. Until then the cost shows as not known.

### Streams

The counts come at the end, and a stream that is stopped early has none: report `usage: null` then, if the provider may have charged.

- OpenAI's chat completions, and most services with that shape, send them only if asked: `stream_options: {"include_usage": true}`. It adds one last chunk with the counts and without choices, so code that reads `chunk.choices[0]` must skip it; take the counts from that chunk and report when the stream has ended. The Responses API has them in `response.completed`.
- Anthropic: use the final message of the client's stream helper (`get_final_message()` in Python). Don't add up events.
- Gemini: the last chunk's usage has the totals.

## The answer

```json
{ "environment": "production", "accepted": 1, "duplicates": 0, "rejected": 0,
  "results": [{ "index": 0, "status": "accepted", "cost_usd": "0.0000772", "priced": "yes" }] }
```

| | |
|---|---|
| `status` | `accepted`, `duplicate` or `rejected`, for each call. One wrong call doesn't hold back the others |
| `cost_usd`, `priced` | What it cost, if `priced` is `yes`. `null` with `partly` or `no`; `reasons` says why. Never 0 for something unknown |
| `notes` | What was left out while the cost was kept: `customer_invalid_id`, `customer_not_stored` (the policy doesn't allow it), `customer_name_invalid`, and the same for the others |
| `code`, `message` | Why a call was rejected |

HTTP 400: the request can't be read. 401: wrong key. 413: too large. 429: too many this minute; wait as `retry-after` says. 5xx: try again later. Anything else isn't worth repeating.

## The module

Whatever the language, the module must:

- never make the app fail, and never make a request wait for AtomicUnit: queue in memory and send from the background, with a timeout of 5 seconds, a limit on what is held, and every error caught. Where nothing runs in the background, as in plain PHP, send after the answer has gone out (`fastcgi_finish_request`, a `defer` or a queue the app already has);
- log, without the key or the record, when records are refused or dropped;
- send an `id` and `at` made when the call happened, so a retry isn't counted twice;
- take the key from `ATOMICUNIT_INGESTION_KEY` and, only if it is set, the address from `ATOMICUNIT_ENDPOINT`;
- apply the policy itself, as below, before anything is queued;
- do nothing if `ATOMICUNIT_DISABLED` is `1`.

## The policy

AtomicUnit discards whatever the policy doesn't allow, but by then it has left the app. So the module must see to it first:

- `disabled`: send neither the id nor the name.
- `named`: the id, and a name if the app has one at hand.
- `anonymous`: no name, and instead of the id a code made with `ATOMICUNIT_ID_SECRET`. An id that isn't a code is discarded. Without the secret leave the id out. Create the secret as `attribution.md` says. If the app has a Node.js part with the SDK, use the same secret: the codes are then the same.

The code is `p_` and the first 22 characters of the base64url form of HMAC-SHA256, with the secret as the key, over the text `atomicunit:v1:` + dimension + `:0::` + id, where the dimension is `customer`, `user`, `feature`, `agent` or `activity`. To check yours: secret `test-secret`, customer `firm_104` gives `p_EErivF50I-O9vFK6HKXvO4`.

If there is a secret, use codes for customers and users that are `named` as well; the SDK does so too.

## Check it

1. Unit test: the module gives the code above, leaves out what the policy disables, and doesn't raise when the address can't be reached.
2. With the Python module, `ATOMICUNIT_DRY_RUN=1` prints each request and sends nothing. In another language, build the same or log one request in a test. Show the owner one.
3. Start every process you changed once, also workers, cron scripts and commands, with imitation services and the dry run. Tests don't load them. Stop only what you started, by its process id.
4. With the key the owner added, make one call that is free or approved, and look at the answer and at Setup.

## Project instructions

```md
## AI and software observation (AtomicUnit)
- Every call to a paid service is followed by a report through `atomicunit.py`, with the provider's usage object unchanged and the model the answer names. A call without one is missing from the costs, and nothing points it out.
- The policy in that file is the owner's choice, made in AtomicUnit. Don't change it or send anything it doesn't allow. Never send prompts, answers or email addresses.
- Customer and user ids come from the verified session; pass null where there is none. Reuse the feature, agent and activity ids in `atomicunit.json`, or add new ones there. Never rename one.
```

Over HTTP there is no way yet to report how often a piece of work succeeded.
