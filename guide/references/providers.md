# What the adapters cover

Tested with the official SDKs, using recorded response shapes.

| Package | Tested versions |
|---|---|
| `@anthropic-ai/sdk` | 0.100.0, 1.16.0, 1.21.0 |
| `openai` | 5.23.2, 6.49.0, 7.79.0, 7.82.1 |
| `@google/genai` | 3.10.0 |
| `@aws-sdk/client-bedrock-runtime` | 3.1191.0 |
| `@mistralai/mistralai` | 4.2.0 |
| `cohere-ai` | 8.3.1 |
| `groq-sdk` | 1.6.0 |
| `@deepgram/sdk` | 5.23.0 |
| `assemblyai` | 4.44.1 |
| `@elevenlabs/elevenlabs-js` | 2.83.0 |
| `@tavily/core` | 1.1.0 |
| `exa-js` | 2.30.0 |
| `@mendable/firecrawl-js` | 4.60.1 |
| `resend` | 6.45.0 |
| `@sendgrid/mail` | 8.1.6 |
| `postmark` | 5.1.1 |
| `@openrouter/sdk` | 1.5.245 |
| `together-ai` | 1.4.0 |
| `@perplexity-ai/perplexity_ai` | 0.46.1 |
| `@cerebras/cerebras_cloud_sdk` | 1.92.0 |
| `voyageai` | 0.6.1 |
| `replicate` | 1.4.0 |
| `@cartesia/cartesia-js` | 6.3.0 |
| `@aws-sdk/client-polly` | 3.1191.0 |
| `linkup-sdk` | 3.8.0 |
| `parallel-web` | 1.8.0 |
| `scrapingbee` | 2.0.0 |
| `apify-client` | 3.0.0 |
| `@pinecone-database/pinecone` | 10.0.0 |
| `@turbopuffer/turbopuffer` | 2.15.0 |
| `mailgun.js` | 14.1.2 |
| `@getbrevo/brevo` | 6.3.0 |
| `mailersend` | 3.9.0 |
| `@aws-sdk/client-sesv2` | 3.1191.0 |
| `twilio` | 6.4.1 |
| `telnyx` | 7.35.0 |
| `@googlemaps/google-maps-services-js` | 3.4.2 |
| `deepl-node` | 2.1.0 |
| `@browserbasehq/sdk` | 2.31.0 |
| `@mapbox/mapbox-sdk` | 0.16.2 |
| `twitter-api-v2` | 1.31.0 |
| `@xdevplatform/xdk` | 0.15.0 |
| `@aws-sdk/client-textract` | 3.1191.0 |
| `@aws-sdk/client-ses` | 3.1191.0 |
| `ai` (Vercel AI SDK) | 5.0.300, 6.0.348, 7.1.7 |
| `@anthropic-ai/claude-agent-sdk` | 0.3.358 |
| `@langchain/openai`, `@langchain/anthropic` | 1.9.1, 1.6.12 |

Other versions from 0.100 (Anthropic) and 5 (OpenAI) probably work. The validator tells you if yours isn't a tested one.

## Measured automatically

| Provider | Calls |
|---|---|
| Anthropic | `messages.create`, `.parse`, `.stream`, and `beta.messages` including the tool runner; `messages.batches`, also under `beta`, when the app reads the results. Cache reads and writes, batch, fast and US-only prices, web search, and the separately billed compaction, advisor and fallback steps |
| OpenAI | `chat.completions.create`, `.parse`, `.stream`; `responses.create`, `.parse`, `.stream`; `embeddings.create`; `images.generate` and `.edit` of GPT Image models; `audio.transcriptions.create`; `audio.translations.create` with `verbose_json`; `audio.speech.create` with `tts-1` and `tts-1-hd`; `batches`, when `batches.retrieve` shows the end. Cache reads and writes, service tiers, long prompts, web and file search |

With `wrap`, 43 more services, in streams too where the service has them. `services.md` has the table "Measured with `wrap`": for each one the calls that are measured, what is counted, what appears as not measured, and what doesn't appear at all.

With `wrapAISDK`, for `ai` 5 to 7: `generateText`, `streamText`, `generateObject`, `streamObject`, agents, `embed`, `embedMany` and, from `ai` 6, `rerank`. Once for each request a model answers, so every step of an agent counts. A failed attempt that wasn't charged doesn't. Reranking is measured if the provider reports its cost; else it appears as not measured.

| Provider in the AI SDK | What is recorded |
|---|---|
| Anthropic, OpenAI | Tokens and tools the provider charges for, under `anthropic` and `openai`. List prices apply if the provider is called at its own address |
| AI Gateway, OpenRouter, xAI, Perplexity | The cost each reports, in US dollars. Without one, such as with the owner's own provider keys, tokens. Perplexity's can be an estimate or its list price before discounts |
| Others | Tokens, under the provider's id: `google`, `google-vertex`, `aws-bedrock`, `mistral`, `groq` and so on |

With `wrapClaudeAgent`: every turn of `query` and of a query begun with `startup`, by model, subagents and Claude Code's own helper calls included, once its `result` message is read. In tokens, not with the package's own estimate `total_cost_usd`. One turn can be many requests and is one record for each model. List prices apply when Claude Code uses an API key at Anthropic's own address. With a Claude subscription, a bearer token, Bedrock, Vertex or another address the tokens are recorded without a price.

With `wrapLangChain`: everything `ChatOpenAI`, `AzureChatOpenAI`, `ChatAnthropic` and `OpenAIEmbeddings` call, as in the table above, streams included, and the models that `bindTools()`, `withStructuredOutput()`, `withConfig()` and LangChain's agents make from a wrapped one.

List prices exist only for Anthropic, OpenAI, the Gemini API, Mistral, Groq, Together, Fireworks, DeepSeek, Cerebras, Cohere and Voyage, called at their own address, and for Tavily, Linkup, ElevenLabs' speech, Amazon Polly, turbopuffer's queries and X's pay-per-use API. OpenAI's images, transcription and speech have them too. Gemini's searches, video and some embeddings have none, nor do Cohere's rerankers, or some models of the others. For everything else the owner adds a price once, except where the service reports what a call cost: Exa, OpenRouter, xAI, Perplexity, Apify and the AI Gateway, and Telnyx for some messages.

## Recorded as "not measured"

The call appears in AtomicUnit so the gap is visible, with no cost:

- Anthropic batch results the app stops reading before the end
- OpenAI `responses.compact`, background responses, image variations, images of DALL·E models, batches of images or videos, and speech of models other than `tts-1` and `tts-1-hd`
- OpenAI transcription or translation whose answer doesn't say what was used: the formats `text`, `srt` and `vtt`, and Whisper translation in any but `verbose_json`
- OpenAI chat streams where the app doesn't set `stream_options: { include_usage: true }`. Suggest adding it: the app then receives one extra final chunk with an empty `choices` list, so check that its stream code copes
- responses the app reads itself with `asResponse()`. `withResponse()` gives the same response and is measured
- with `wrap`: the calls `services.md` lists as shown as not measured, and a stream the app stops reading
- with `wrapAISDK`: images, speech and transcription, reranking without a reported cost, and a stream the app stops reading
- calls that time out or are cancelled, which the provider may still charge for

## Batches

A batch is recorded once, however many processes look at it, at the batch price and the time it ended. In the process that started it, it belongs to the context it was started in. If another job collects it, call `batches.retrieve` or `batches.results` there inside `withContext` with the same customer and feature. One batch has one context: for a batch with requests of several customers, leave the customer out.

## Partly measured

- With `wrapClaudeAgent`, the first turn of a session resumed (`resume`, `continue`) after another process, or an earlier run of this one, went on with it. Claude Code gives totals of the whole session then, so only the main conversation's part is recorded, as `partial` with the reason `resumed_session`: subagents and helper calls of that turn are missing. Later turns are complete.
- With `wrapClaudeAgent`, a turn the app stops reading, or that is aborted, before its `result`: the input of the calls seen is counted, the output isn't known.
- An Anthropic or OpenAI stream the app stops reading: the input is counted, the output isn't known.
- An OpenAI batch: the tokens are priced, web searches and other tools in it aren't known.
- Google searches of Gemini 3 and later: the answer lists only those behind a source it cites, and Google also charges for the others. The count can be too low.
- Code execution, hosted containers and image generation tools inside a response: the tokens are priced, the tool's own charge isn't.

## Not visible at all

- For services measured with `wrap`: the calls `services.md` lists as not shown, and any other call it doesn't name. Record them with `recordUsage` if the app uses them
- Clients that aren't wrapped. A copy made with `withOptions()` after wrapping is wrapped by itself; one made before isn't
- A call whose answer the SDK can't follow, such as after an update of the provider's package. The SDK reports `call_not_followed`
- A streamed call whose stream the app never reads, or a call whose promise nobody awaits. With `wrap`, also a stream read with `getReader()`, `tee()` or `pipeTo()` instead of `for await`
- A batch whose end the app never asks for: OpenAI's with `batches.retrieve` (`batches.list` doesn't count), Anthropic's with `batches.results`. The client used there must be wrapped, also if another job started the batch
- OpenAI videos, realtime sessions and legacy `completions`. Record them with `recordUsage` if the app uses them
- Anthropic's and OpenAI's own packages for Amazon Bedrock, Google Cloud and Azure: usage is recorded if the client has the same shape, but not priced until the owner adds prices
- Models of the AI SDK that don't come from a wrapped provider, including a model named as text unless the default provider is wrapped, and realtime models. Video appears only with some versions, as not measured: don't rely on it
- A Replicate prediction the app starts and never asks about again
- LangChain models that `wrapLangChain` doesn't know, such as Gemini's or Groq's, and models LangChain makes itself from text, as in `initChatModel("openai:…")` or `createAgent({ model: "openai:…" })`. Create the model and wrap it instead
- Calls the app makes to Claude Code without the package, such as by running `claude -p` itself
- Other frameworks that call providers without the official SDKs. Use `recordUsage` with the token counts they return, and these metric names: `input_uncached_tokens`, `input_cache_read_tokens`, `input_cache_write_5m_tokens`, `output_tokens`. Each token goes under exactly one name. With OpenAI-style totals, subtract cached tokens from the input first
- The final request of an app that crashes before sending

## Other services

`services.md` lists the common ones, with the id, method and metric names to record each under. For a service it doesn't list:

| Service | Use |
|---|---|
| Priced per call or per unit | `recordUsage` with a short lowercase id, the unit as the metric, and the plan or option that changes the price as `modelId` |
| A service that returns the price | `recordCost` with that price and its charge id |
| Hosting, database, fixed monthly plans | Nothing in code. The owner enters the bill under Fixed costs |

Record after the call succeeds, next to the code that makes it. Write the record once, in the app's own wrapper for that service, not at every place it is used.
