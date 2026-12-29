# Services

<!-- Made from services.json by `npm run services:build`. Don't edit. -->

The paid services AtomicUnit knows, checked on 2026-12-16. The same list is in `services.json` next to `SKILL.md`.

For each paid service the app uses, find it here by package or name, and record it under its id with the metrics shown, so every app reports it the same way. Name it by that id in `atomicunit.json` under `services`. A service that isn't here can still be recorded: choose a short lowercase id and metric names, and say so in `atomicunit.json`.

Prices aren't in this list. AtomicUnit has list prices for some services; the owner adds a price once for the rest, and until then costs show as "not priced", never as zero.

## Measured by the SDK

Wrap the client where it is created. Nothing else to record.

| Service | Id | Packages | Note |
|---|---|---|---|
| [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) | `anthropic` | `@anthropic-ai/sdk`, `@anthropic-ai/bedrock-sdk`, `@anthropic-ai/vertex-sdk` | Wrap the client with wrapAnthropic. Calls through Amazon Bedrock or Google Cloud are measured too, but list prices apply only to Anthropic's own API: the owner adds a price for those. Batches are recorded when the app reads their results. Through the Vercel AI SDK, use wrapAISDK. |
| [OpenAI](https://developers.openai.com/api/docs/pricing) | `openai` | `openai` | Wrap the client with wrapOpenAI. Images, transcription and speech are measured where the answer says what was used. Batches are recorded when the app retrieves them after they end. One pointed at OpenRouter, DeepSeek, xAI, Fireworks, Together AI or another service on this list is wrapped with wrap and that service's id instead. Through the Vercel AI SDK, use wrapAISDK. |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/pricing) | `vercel-ai-gateway` | — | Measured through the AI SDK, with wrapAISDK. The gateway reports what each call cost. With the owner's own provider keys it doesn't: the tokens are recorded instead, and the owner adds a price. |

## Measured with `wrap`

Wrap the official client where it is created, such as `atomicunit.wrap("groq", new Groq())`, and don't record its calls by hand as well: they would count twice. Calls under "Shown as not measured" appear in AtomicUnit without a cost. Those under "Not shown" don't appear at all: if the app uses them, or calls the service without this package, record them by hand under the same id, as the sections below say. `openai` as the package means the service is called with OpenAI's client, pointed at its address.

| Service | Id | Wrap | Package | Measured calls | What is counted | Shown as not measured | Not shown |
|---|---|---|---|---|---|---|---|
| Google Gemini API | `google` | `wrap("google", client)` | `@google/genai` | `models.generateContent`, `generateContentStream`, `embedContent`, and chats. Automatic function calling counts each request | Tokens, with cached, audio and image tokens apart, and Google searches | Imagen pictures, video, and embeddings whose answer has no token count | The Live API, the Interactions API, batches and cache storage |
| Google Vertex AI (Agent Platform) | `google-vertex` | `wrap("google", client)` | `@google/genai` | `models.generateContent`, `generateContentStream`, `embedContent`, and chats. Automatic function calling counts each request | Tokens, with cached, audio and image tokens apart, and Google searches | Imagen pictures, video, and embeddings whose answer has no token count | The Live API, the Interactions API, batches and cache storage |
| Amazon Bedrock | `aws-bedrock` | `wrap("aws-bedrock", client)` | `@aws-sdk/client-bedrock-runtime` | `ConverseCommand`, `ConverseStreamCommand` | Tokens, with cache reads and writes apart. Of a model address only the last part is sent, never the account number | `InvokeModel` | Agents and batches, which have clients of their own |
| Mistral AI | `mistral` | `wrap("mistral", client)` | `@mistralai/mistralai` | `chat`, `fim` and `agents`: `complete`, `parse`, `stream`, `parseStream`; `embeddings.create`; `ocr.process` | Tokens, cached tokens, seconds of audio, pages | — | Audio transcription, conversations and batches |
| Cohere | `cohere` | `wrap("cohere", client)` | `cohere-ai` | `chat`, `chatStream`, `embed`, `rerank`, with `CohereClientV2` and `CohereClient` | What Cohere says it bills: tokens or search units | — | Embed jobs, fine-tuning, and older calls such as `generate` |
| Groq | `groq` | `wrap("groq", client)` | `groq-sdk` | `chat.completions.create`, `embeddings.create` | Tokens, for each model a compound system used | Speech, transcription, translation and batches | — |
| OpenRouter | `openrouter` | `wrap("openrouter", client)` | `@openrouter/sdk` | Own client: `chat.send`, `responses.send`, `embeddings.generate`. OpenAI's client: `chat.completions.create`, `completions.create`, `responses.create`, `embeddings.create` | The cost it reports, in US dollars. With your own provider keys in OpenRouter that is only its fee, so tokens are counted instead | With OpenAI's client: images, video, speech, transcription and batches | With its own client: images, video, speech, transcription, reranking and batches |
| Together AI | `together` | `wrap("together", client)` | `together-ai` | `chat.completions.create`, `completions.create`, `embeddings.create`, `rerank.create`. OpenAI's client also: `responses.create` | Tokens, with cached tokens apart | Images, video, speech, transcription and batches started with `create`; streams without totals | Dedicated endpoints, fine-tuning and evaluations |
| Fireworks AI | `fireworks` | `wrap("fireworks", client)` | `openai` | `chat.completions.create`, `completions.create`, `responses.create`, `embeddings.create` | Tokens, with cached tokens apart | Images, video, speech, transcription and batches started with `create`; streams without totals | Dedicated deployments and fine-tuning |
| DeepSeek | `deepseek` | `wrap("deepseek", client)` | `openai` | `chat.completions.create`, `completions.create`, `responses.create`, `embeddings.create` | Tokens, with cached tokens apart | Chat streams where the app doesn't set `include_usage` | — |
| Grok (xAI) | `xai` | `wrap("xai", client)` | `openai` | `chat.completions.create`, `completions.create`, `responses.create`, `embeddings.create` | The cost it reports, tools included. Tokens if it reports none | Images, video, speech, transcription and batches started with `create`; streams without totals | xAI's own calls that OpenAI's client doesn't have |
| Perplexity | `perplexity` | `wrap("perplexity", client)` | `@perplexity-ai/perplexity_ai` | `chat.completions.create`, `responses.create`, `embeddings.create`, `search.create` | The cost it reports, which can be an estimate or the list price before discounts. Tokens if it reports none. Searches as requests | Batches | Asynchronous deep research, contextualized embeddings and browser sessions |
| Cerebras | `cerebras` | `wrap("cerebras", client)` | `@cerebras/cerebras_cloud_sdk` | `chat.completions.create`, `completions.create` | Tokens, with cached tokens apart | Streams without totals | Dedicated endpoints |
| Voyage AI | `voyage` | `wrap("voyage", client)` | `voyageai` | `embed`, `multimodalEmbed`, `contextualizedEmbed`, `rerank` | Tokens. What Voyage charges for images and video by size isn't counted apart | — | Batches |
| Replicate | `replicate` | `wrap("replicate", client)` | `replicate` | `run`, `predictions.create`, `deployments.predictions.create`, once the app has seen the end through `run`, `wait` or `predictions.get` | Seconds the model ran, once for each prediction | Streams, trainings, and predictions whose result goes to a webhook or that `run` stops waiting for | Predictions the app starts and never asks about again |
| Deepgram | `deepgram` | `wrap("deepgram", client)` | `@deepgram/sdk` | `listen.v1.media.transcribeUrl`, `transcribeFile` | Seconds of audio, times the channels if `multichannel` is set | — | Live transcription, speech and voice agents |
| AssemblyAI | `assemblyai` | `wrap("assemblyai", client)` | `assemblyai` | `transcripts.transcribe` | Seconds of audio of a finished transcript. Extras such as summaries aren't counted apart | — | Live transcription, the LLM gateway, and transcripts the app submits and checks itself |
| ElevenLabs | `elevenlabs` | `wrap("elevenlabs", client)` | `@elevenlabs/elevenlabs-js` | `textToSpeech` and `textToDialogue`: `convert`, `stream`, and both `WithTimestamps` | Characters of the text. Only how many, never the text | — | Transcription, music, sound effects, live speech and voice agents |
| Cartesia | `cartesia` | `wrap("cartesia", client)` | `@cartesia/cartesia-js` | `tts.generate`, `generateSSE`, `infill` | Characters of the text. Only how many, never the text | Transcription of a file | Live speech and transcription, and voice agents |
| Amazon Polly | `aws-polly` | `wrap("aws-polly", client)` | `@aws-sdk/client-polly` | `SynthesizeSpeechCommand`, `StartSpeechSynthesisTaskCommand` | Characters it says it billed | — | Live speech in both directions |
| Tavily | `tavily` | `wrap("tavily", client)` | `@tavily/core` | `search`, `extract`, `crawl`, `map`, `research`, if the call sets `includeUsage: true` | Credits | Calls without `includeUsage: true` | — |
| Exa | `exa` | `wrap("exa", client)` | `exa-js` | `search`, `findSimilar`, `getContents`, `answer`, and their streams | The cost Exa reports, in US dollars. Exa calls it an estimate | — | Agents, research and websets |
| Firecrawl | `firecrawl` | `wrap("firecrawl", client)` | `@mendable/firecrawl-js` | `scrape`, `crawl`, `batchScrape`, `extract`, `agent`, `parse`; `search` and `map` if the answer has the credits | Credits the finished job reports | Jobs started without waiting, and answers without credits | — |
| Linkup | `linkup` | `wrap("linkup", client)` | `linkup-sdk` | `search`, `fetch` | Requests, by depth and kind of answer | Research and tasks | — |
| Parallel | `parallel` | `wrap("parallel", client)` | `parallel-web` | `search` and `extract`, also in `beta`; searches for images, shopping, flights and places | The items its answer says it charged | Tasks | Task groups, monitors, hotels, responses and decisions |
| ScrapingBee | `scrapingbee` | `wrap("scrapingbee", client)` | `scrapingbee` | All calls of its client | Credits, from the answer's header | Answers without the Spb-cost header | — |
| Apify | `apify` | `wrap("apify", client)` | `apify-client` | `actor().call`, `task().call` | The cost the finished run reports, in US dollars | Runs that end without a cost | Runs the app starts without waiting for them |
| Browserbase | `browserbase` | `wrap("browserbase", client)` | `@browserbasehq/sdk` | `sessions.create`, once the app has seen the end through `sessions.retrieve` or `sessions.update`; `search.web`; `fetchAPI.create` | Browser minutes by the size of the browser, bytes through its proxies, searches and fetches | Agent runs | Sessions whose end the app never asks for, or asks for in another process: call `sessions.retrieve(id)` once after closing the browser. Models used through its Model Gateway |
| Pinecone | `pinecone` | `wrap("pinecone", client)` | `@pinecone-database/pinecone` | `query`, `fetch`, `fetchByMetadata`, `searchRecords`, with and without a namespace; `inference.embed`, `inference.rerank` | Read units, tokens and rerank units. Never the name of an index or namespace | — | Writes, deletes, storage and assistants |
| turbopuffer | `turbopuffer` | `wrap("turbopuffer", client)` | `@turbopuffer/turbopuffer` | `query`, `multiQuery`, `write` | Bytes it says it billed. Never the name of a namespace | — | Storage |
| Resend | `resend` | `wrap("resend", client)` | `resend` | `emails.send`, `batch.send` | Recipients: to, cc and bcc. Only how many, never the addresses | Broadcasts | — |
| SendGrid | `sendgrid` | `wrap("sendgrid", client)` | `@sendgrid/mail` | `send`, `sendMultiple` | Recipients: to, cc and bcc. Only how many. Not those sent in sandbox mode | Emails sent with a callback | Marketing campaigns |
| Postmark | `postmark` | `wrap("postmark", client)` | `postmark` | `sendEmail`, `sendEmailWithTemplate`, and both batches | Recipients: to, cc and bcc. Only how many | Bulk email | — |
| Mailgun | `mailgun` | `wrap("mailgun", client)` | `mailgun.js` | `messages.create` | Recipients: to, cc and bcc. Only how many. A mailing list counts as one address. Not those sent in test mode | — | Email validation |
| Brevo | `brevo` | `wrap("brevo", client)` | `@getbrevo/brevo` | `transactionalEmails.sendTransacEmail`, `transactionalSms.sendTransacSms` | Recipients of emails: to, cc and bcc, only how many, and not those sent in the sandbox. SMS segments, by calling code | — | Campaigns and WhatsApp |
| MailerSend | `mailersend` | `wrap("mailersend", client)` | `mailersend` | `email.send`, `email.sendBulk` | Recipients: to, cc and bcc. Only how many | — | Text messages and email verification |
| Amazon SES | `aws-ses` | `wrap("aws-ses", client)` | `@aws-sdk/client-sesv2` | Single and bulk emails, with `@aws-sdk/client-sesv2` and `@aws-sdk/client-ses` | Recipients: to, cc and bcc. Only how many. Not the size of attachments | Raw messages whose recipients are only in their headers | — |
| Twilio | `twilio` | `wrap("twilio", client)` | `twilio` | `messages.create`, with a promise or a callback | SMS segments, picture and WhatsApp messages, by calling code, such as `sms-44`. Never the number or the text | Calls, and SMS sent through a Messaging Service, whose segments aren't known yet | Verify, Lookup and everything else |
| Telnyx | `telnyx` | `wrap("telnyx", client)` | `telnyx` | `messages.send` | Its cost if it gives one in US dollars. Else SMS segments and picture messages, by calling code. Never the number or the text | Answers without a cost or segments | Calls, Verify, WhatsApp, group messages, and its other ways to send, such as `sendLongCode` |
| X | `x` | `wrap("x", client)` | `twitter-api-v2` | Reading posts, users, followers, likes and direct messages, and creating posts, with `twitter-api-v2` and `@xdevplatform/xdk` | Everything in an answer, by kind. A post, user or media read again on the same UTC day isn't counted again, as far as this process knows | Streams, lists, spaces, communities, trends, counts, and every other action X charges for, such as likes, follows, deleting and direct messages | Version 1.1 of the API, and events sent to a webhook |
| Google Maps Platform | `google-maps` | `wrap("google-maps", client)` | `@googlemaps/google-maps-services-js` | Geocoding, directions, places, roads, elevation, time zone, geolocation, distance matrix | Requests, and elements of a matrix. Refused requests aren't counted | — | Maps shown in the browser. Which fields of a place were asked for isn't recorded, though it can change the price |
| Mapbox | `mapbox` | `wrap("mapbox", client)` | `@mapbox/mapbox-sdk` | Geocoding, directions, matrix, map matching, isochrone, optimization, tilequery and static images. Wrap the base client, and make each service with it | Requests, and elements of a matrix | Uploads and published tilesets | Maps shown in the browser or an app, a service made with its own access token, and managing styles, datasets and tokens |
| DeepL | `deepl` | `wrap("deepl", client)` | `deepl-node` | `translateText`, `translateDocument` | Characters it says it billed | DeepL Write's `rephraseText` | DeepL Write's `correctText`, and voice |
| Amazon Textract | `aws-textract` | `wrap("aws-textract", client)` | `@aws-sdk/client-textract` | `DetectDocumentText`, `AnalyzeDocument`, `AnalyzeExpense`, `AnalyzeID` | Pages, by what was asked for | Jobs the app starts and collects later | — |

## Record with `recordUsage`

After each successful call, in the app's own wrapper for the service. Use the id as `provider`, and only the metrics listed. Take quantities from the response, never from the text. If the response doesn't say, record `status: "unknown"` with `usage: []`.

### Google Gemini API: `google`

Packages: `@google/genai`. [Prices](https://aistudio.google.com/docs/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens, minus cached and audio tokens, plus those tools returned |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `input_audio_tokens` | audio input token | the model id the response reports | prompt tokens of audio that weren't cached |
| `output_tokens` | output token | the model id the response reports | output tokens, plus thinking tokens, minus audio and image tokens |
| `output_audio_tokens` | audio output token | the model id the response reports | output tokens of audio |
| `output_image_tokens` | image output token | the model id the response reports | output tokens of images |
| `search_queries` | search query | the model id the response reports | different Google searches the response lists; 1 at most with Gemini 2.5 and older, which Google charges by the prompt |

Take the counts from the response's usage, never from the text. Each token goes under exactly one metric. From 12 January 2027 Google charges 1.25 times the input price for tokens a Gemini 4 model writes to its cache. Its answers don't say how many, so AtomicUnit counts them as ordinary input and the cost shown can be too low. Don't estimate them.

### Google Vertex AI (Agent Platform): `google-vertex`

[Prices](https://cloud.google.com/model-garden/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id | prompt tokens, minus cached and audio tokens, plus those tools returned |
| `input_cache_read_tokens` | cached input token | the model id | cached tokens from the response's usage |
| `input_audio_tokens` | audio input token | the model id | prompt tokens of audio that weren't cached |
| `output_tokens` | output token | the model id | output tokens, plus thinking tokens, minus audio and image tokens |
| `output_audio_tokens` | audio output token | the model id | output tokens of audio |
| `output_image_tokens` | image output token | the model id | output tokens of images |
| `search_queries` | search query | the model id | different Google searches the response lists; 1 at most with Gemini 2.5 and older, which Google charges by the prompt |

Google now calls it Gemini Enterprise Agent Platform. Claude on Vertex through @anthropic-ai/vertex-sdk is wrapped with wrapAnthropic instead, and recorded as anthropic. Cache writes of Gemini 4 models: as under google.

### Amazon Bedrock: `aws-bedrock`

Packages: `@aws-sdk/client-bedrock-runtime`. [Prices](https://aws.amazon.com/bedrock/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id called | inputTokens from the response's usage, without cached tokens |
| `input_cache_read_tokens` | cached input token | the model id called | cached tokens from the response's usage |
| `input_cache_write_5m_tokens` | 5-minute cache write token | the model id called | cache writes the response lists with a 5-minute life |
| `input_cache_write_1h_tokens` | 1-hour cache write token | the model id called | cache writes the response lists with a 1-hour life |
| `input_cache_write_unspecified_tokens` | cache write token | the model id called | cacheWriteInputTokens whose life the response doesn't say |
| `output_tokens` | output token | the model id called | outputTokens from the response's usage |

Claude through @anthropic-ai/bedrock-sdk is wrapped with wrapAnthropic instead, and recorded as anthropic.

### Mistral AI: `mistral`

Packages: `@mistralai/mistralai`. [Prices](https://mistral.ai/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens from the response's usage, minus cached tokens |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `output_tokens` | output token | the model id the response reports | completion tokens from the response's usage |
| `audio_seconds` | second of audio | the model id the response reports | seconds of audio in the prompt, from the response's usage |
| `pages` | page | the model id the response reports | pages processed, from an OCR response |

### Cohere: `cohere`

Packages: `cohere-ai`. [Prices](https://cohere.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id | billed input tokens from the response |
| `output_tokens` | output token | the model id | billed output tokens from the response |
| `search_units` | search unit | the rerank model id | billed search units from a rerank response |

### Groq: `groq`

Packages: `groq-sdk`. No pricing page found.

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens from the response's usage, minus cached tokens |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `output_tokens` | output token | the model id the response reports | completion tokens from the response's usage |

No pricing page could be opened on 15 December 2026; the owner prices it from their Groq account.

### Together AI: `together`

Packages: `together-ai`. [Prices](https://www.together.ai/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens, minus cached tokens |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `output_tokens` | output token | the model id the response reports | output tokens, reasoning included |

It also works with the `openai` client pointed at Together AI.

### Fireworks AI: `fireworks`

[Prices](https://fireworks.ai/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens, minus cached tokens |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `output_tokens` | output token | the model id the response reports | output tokens, reasoning included |

It has no client of its own here: wrap the `openai` client that points at its address, instead of using wrapOpenAI.

### DeepSeek: `deepseek`

[Prices](https://api-docs.deepseek.com/quick_start/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens, minus cached tokens |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `output_tokens` | output token | the model id the response reports | output tokens, reasoning included |

It has no client of its own here: wrap the `openai` client that points at its address, instead of using wrapOpenAI.

### Cerebras: `cerebras`

Packages: `@cerebras/cerebras_cloud_sdk`. [Prices](https://www.cerebras.ai/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the model id the response reports | prompt tokens, minus cached tokens |
| `input_cache_read_tokens` | cached input token | the model id the response reports | cached tokens from the response's usage |
| `output_tokens` | output token | the model id the response reports | output tokens, reasoning included |

### Voyage AI: `voyage`

Packages: `voyageai`. [Prices](https://docs.voyageai.com/docs/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `input_uncached_tokens` | input token | the embedding or rerank model | total_tokens from the response's usage |

### Replicate: `replicate`

Packages: `replicate`. [Prices](https://replicate.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `prediction_seconds` | second of model time | the model, as owner/name | metrics.predict_time of the finished prediction |

Most models are billed by running time, at a rate that depends on the hardware; some are billed per output or token, which the seconds don't show. If the finished prediction has no predict_time, record status unknown.

### Deepgram: `deepgram`

Packages: `@deepgram/sdk`. [Prices](https://deepgram.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `audio_seconds` | second of audio | the model used, such as nova-3 | the audio length in seconds from the response's metadata |

### AssemblyAI: `assemblyai`

Packages: `assemblyai`. [Prices](https://www.assemblyai.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `audio_seconds` | second of audio | the speech model used | the audio length in seconds of the finished transcript |

### ElevenLabs: `elevenlabs`

Packages: `@elevenlabs/elevenlabs-js`, `elevenlabs`. [Prices](https://elevenlabs.io/pricing/api).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `text_characters` | character | the voice model used | the characters sent for speech |

### Cartesia: `cartesia`

Packages: `@cartesia/cartesia-js`. [Prices](https://www.cartesia.ai/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `text_characters` | character | the voice model used, such as sonic-3 | characters of the text, counted before the call. Send only how many, never the text |

### Amazon Polly: `aws-polly`

Packages: `@aws-sdk/client-polly`. [Prices](https://aws.amazon.com/polly/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `text_characters` | character | the engine: standard, neural, long-form or generative | RequestCharacters from the response |

### Tavily: `tavily`

Packages: `@tavily/core`, `tavily`. [Prices](https://docs.tavily.com/documentation/api-credits).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `api_credits` | API credit | the endpoint and depth, such as search-advanced | usage.credits from the response when the call sets includeUsage: true |

Without includeUsage, Tavily documents 1 credit for a basic search and 2 for an advanced one; for other endpoints set includeUsage rather than guess.

### Firecrawl: `firecrawl`

Packages: `@mendable/firecrawl-js`. [Prices](https://www.firecrawl.dev/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `api_credits` | credit | the endpoint, such as scrape or crawl | creditsUsed from the response's metadata |

If the response doesn't report creditsUsed, record status unknown rather than counting pages.

### Linkup: `linkup`

Packages: `linkup-sdk`. [Prices](https://docs.linkup.so/pages/documentation/platform/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `api_requests` | API request | the call and what its price depends on, such as search-standard, search-deep-answer or fetch-js | 1 for each successful call |

### Parallel: `parallel`

Packages: `parallel-web`. [Prices](https://docs.parallel.ai/getting-started/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `units` | unit | the item's name in the response's usage list | the item's count in the response's usage list |

One answer can list several items: record each one.

### ScrapingBee: `scrapingbee`

Packages: `scrapingbee`. [Prices](https://www.scrapingbee.com/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `api_credits` | API credit | the call, such as html-api or google-search | the Spb-cost header of the response |

Plans are a monthly fee with credits included. The owner can price a credit as the plan's fee divided by the credits it includes.

### Browserbase: `browserbase`

Packages: `@browserbasehq/sdk`, `browserbase`. [Prices](https://www.browserbase.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `browser_minutes` | browser minute | session, or session-large and session-xlarge for the bigger browsers | minutes from the session's start to its end |
| `proxy_bytes` | byte through a proxy | the same as for the session's minutes | proxyBytes of the ended session, if there are any |
| `api_requests` | search or fetch | search or fetch, with what the price depends on, such as search-exa-deep or fetch-proxies | 1 for each successful call |

### Pinecone: `pinecone`

Packages: `@pinecone-database/pinecone`. [Prices](https://www.pinecone.io/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `read_units` | read unit | index. Not the index's name, which can be a customer's | usage.readUnits from a query or fetch response |
| `input_uncached_tokens` | input token | index, or the hosted model called | tokens embedded, from the response's usage |
| `rerank_units` | rerank unit | index, or the hosted model called | rerank units from the response's usage |

Writes and storage aren't reported per call: the owner can enter the invoice under Fixed costs to compare. If the app already records the index's name as the model id, keep it: the owner's price is for that name.

### turbopuffer: `turbopuffer`

Packages: `@turbopuffer/turbopuffer`. [Prices](https://turbopuffer.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `bytes_queried` | byte of queries | namespace. Not the namespace's name, which can be a customer's | billing.billable_logical_bytes_queried from the response |
| `bytes_returned` | byte of results | namespace | billing.billable_logical_bytes_returned from the response |
| `bytes_written` | byte of writes | namespace | billing.billable_logical_bytes_written from the response |

Plans have a monthly minimum.

### Resend: `resend`

Packages: `resend`. [Prices](https://resend.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | the number of recipients the email was sent to |

Most plans are a monthly fee with emails included. The owner can price an email as the plan's fee divided by the emails it includes.

### SendGrid: `sendgrid`

Packages: `@sendgrid/mail`. No pricing page found.

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | the number of recipients the email was sent to |

Most plans are a monthly fee with emails included.

### Postmark: `postmark`

Packages: `postmark`. [Prices](https://postmarkapp.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | the number of recipients the email was sent to |

Most plans are a monthly fee with emails included.

### Mailgun: `mailgun`

Packages: `mailgun.js`. No pricing page found.

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | recipients of each accepted email: to, cc and bcc |

Most plans are a monthly fee with emails included. Its pricing page couldn't be checked automatically on 16 December 2026.

### Brevo: `brevo`

Packages: `@getbrevo/brevo`. [Prices](https://www.brevo.com/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | recipients of each accepted email: to, cc and bcc |
| `sms_segments` | SMS segment | sms-<calling code of the recipient>, such as sms-1 or sms-44. Never the number | smsCount from the response |

Most plans are a monthly fee with emails included.

### MailerSend: `mailersend`

Packages: `mailersend`. [Prices](https://www.mailersend.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | recipients of each accepted email: to, cc and bcc |

Most plans are a monthly fee with emails included.

### Amazon SES: `aws-ses`

Packages: `@aws-sdk/client-sesv2`, `@aws-sdk/client-ses`. [Prices](https://aws.amazon.com/ses/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `emails_sent` | email | email | recipients of each accepted email: to, cc and bcc |

### Twilio: `twilio`

Packages: `twilio`. [Prices](https://www.twilio.com/en-us/sms/pricing/us).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `sms_segments` | SMS segment | sms-<calling code of the recipient>, such as sms-1 or sms-44. Never the number | numSegments of the sent message |
| `call_minutes` | call minute | voice-<calling code>, such as voice-1 | the call's duration in seconds, divided by 60 and rounded up |
| `messages_sent` | message | mms-<calling code> or whatsapp-<calling code> | 1 for each picture or WhatsApp message |

Prices depend on the country, so its calling code is part of the model id. If the app already records another name, such as sms-us, keep it: the owner's price is for that name. A message sent through a Messaging Service reports 0 segments at first: then record status unknown. Twilio's price field can take up to a day to fill in, so don't wait for it.

### Telnyx: `telnyx`

Packages: `telnyx`. [Prices](https://telnyx.com/pricing/messaging).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `sms_segments` | SMS segment | sms-<calling code of the recipient>, such as sms-1 or sms-44. Never the number | data.parts from the response |
| `messages_sent` | message | mms-<calling code> | 1 for each picture message |

If the answer says what the message cost in US dollars, the wrapper records that instead.

### X: `x`

Packages: `twitter-api-v2`, `@xdevplatform/xdk`. [Prices](https://docs.x.com/x-api/getting-started/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `posts_read` | post read | api-pay-per-use | posts in the response: those in data, and those in includes.tweets |
| `users_read` | user profile read | api-pay-per-use | users in the response: those in data, and those in includes.users |
| `follows_read` | follower or following read | api-pay-per-use | accounts returned by a followers or following request |
| `likes_read` | like read | api-pay-per-use | likes in the response |
| `media_read` | picture or video read | api-pay-per-use | media in includes.media, which a request gets by asking for attachments.media_keys |
| `dm_events_read` | direct message event read | api-pay-per-use | events in the response |
| `owned_reads` | read of your own data | api-pay-per-use | everything returned by a request X counts as an Owned Read, instead of the metrics above |
| `posts_created` | post created | api-pay-per-use | 1 for each post without a link |
| `posts_with_url_created` | post with a link created | api-pay-per-use | 1 for each post whose text has a link |

Formerly Twitter. The modelId is the plan: api-pay-per-use has list prices; for an Enterprise contract use api-enterprise, and the owner adds its price. X charges for everything in a response, so one call can have several metrics. It doesn't charge again for the same post, user or media on the same UTC day: leave those out if the app already knows it read them that day, otherwise count them. Owned Reads are the app owner's own account only; X's page lists the requests. A wrapped client can't tell whose account it is or which plan it has: it counts Owned Reads as ordinary ones, at a higher price, and always uses api-pay-per-use. For an app that mostly reads its owner's own account, or one with an Enterprise contract, record by hand instead of wrapping. For anything else X charges for, choose a metric name, and the owner adds its price.

### Google Maps Platform: `google-maps`

Packages: `@googlemaps/google-maps-services-js`. [Prices](https://mapsplatform.google.com/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `api_requests` | request | the API called, such as geocoding or places-text-search | 1 per request |
| `matrix_elements` | route element | distance-matrix | origins times destinations, from the response's rows |

### Mapbox: `mapbox`

Packages: `@mapbox/mapbox-sdk`. [Prices](https://www.mapbox.com/pricing).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `api_requests` | request | the API called, such as geocoding, geocoding-permanent or directions | 1 per request |
| `matrix_elements` | matrix element | matrix | sources times destinations |

### DeepL: `deepl`

Packages: `deepl-node`. [Prices](https://www.deepl.com/en/pro).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `text_characters` | character | translate or translate-document | billedCharacters from the result |

### Amazon Textract: `aws-textract`

Packages: `@aws-sdk/client-textract`. [Prices](https://aws.amazon.com/textract/pricing/).

| Metric | Unit | `modelId` | Quantity |
|---|---|---|---|
| `pages` | page | what was asked for: detect-text, analyze-expense, analyze-id, or analyze- and the features, such as analyze-forms-tables | DocumentMetadata.Pages from the response |

## Record with `recordCost`

The service reports the price of each call. Record it once, with a `sourceId`, and never also with `recordUsage`.

| Service | Id | Packages | Amount |
|---|---|---|---|
| [OpenRouter](https://openrouter.ai/pricing) | `openrouter` | `@openrouter/sdk` | usage.cost from the response, in USD, with the response's id as sourceId. It also works with the `openai` client pointed at OpenRouter. With the owner's own provider keys, OpenRouter's figure is only its fee: the tokens are recorded instead, and the owner adds a price. It is one if usage.is_byok is true, or if that is missing and cost is less than half of usage.cost_details.upstream_inference_cost. |
| [Grok (xAI)](https://docs.grok.com/developers/models) | `xai` | — | usage.cost_in_usd_ticks from the response, divided by 10,000,000,000, in USD, with the response's id as sourceId. It has no client of its own here: wrap the `openai` client that points at its address, instead of using wrapOpenAI. If a response has no cost, its tokens are recorded, and the owner adds a price. |
| [Perplexity](https://docs.perplexity.ai/docs/getting-started/pricing) | `perplexity` | `@perplexity-ai/perplexity_ai` | usage.cost.total_cost from the response, in USD, with the response's id as sourceId. The cost it reports is an estimate or its list price, before the account's discounts and credits: the bill can differ. Calls of its Search API don't report a cost: they count as metric api_requests with model id search, and the owner adds a price. |
| [Exa](https://exa.ai/pricing) | `exa` | `exa-js` | costDollars.total from the response, in USD, with an id you create for the call as sourceId. Exa calls this figure an estimate. If the response has no costDollars, use recordUsage with metric search_requests and status unknown. |
| [Apify](https://apify.com/pricing) | `apify` | `apify-client` | the finished run's usageTotalUsd, in USD, with the run id as sourceId |

## Payments

Nothing to record: AtomicUnit observes what an app uses and spends, not what its customers pay.

| Service | Id | Packages | Note |
|---|---|---|---|
| [Stripe](https://stripe.com/pricing) | `stripe` | `stripe` | Leave payment code as it is. List it in atomicunit.json as "not tracked: payments". |

## Fixed costs: nothing in code

Billed as a monthly plan or for the whole account. The owner enters the bill under Fixed costs in AtomicUnit. List it in `atomicunit.json` as `"fixed cost"`.

| Service | Id | Packages | Note |
|---|---|---|---|
| [Vercel](https://vercel.com/pricing) | `vercel` | `@vercel/blob`, `@vercel/kv`, `@vercel/postgres` |  |
| [Render](https://render.com/pricing) | `render` | — |  |
| [Fly.io](https://fly.io/pricing/) | `fly` | — |  |
| [Railway](https://railway.com/pricing) | `railway` | — |  |
| [Cloudflare](https://www.cloudflare.com/plans/) | `cloudflare` | — |  |
| [Amazon Web Services](https://aws.amazon.com/pricing/) | `aws` | `@aws-sdk/client-s3` |  |
| [Supabase](https://supabase.com/pricing) | `supabase` | `@supabase/supabase-js` |  |
| [Neon](https://neon.com/pricing) | `neon` | `@neondatabase/serverless` |  |
| [Upstash](https://upstash.com/pricing/redis) | `upstash` | `@upstash/redis` |  |
| [Clerk](https://clerk.com/pricing) | `clerk` | `@clerk/nextjs`, `@clerk/backend` |  |
| [Sentry](https://sentry.io/pricing/) | `sentry` | `@sentry/nextjs`, `@sentry/node` |  |
| [PostHog](https://posthog.com/pricing) | `posthog` | `posthog-node` |  |
| [GitHub](https://github.com/pricing) | `github` | — |  |

## Frameworks

| Package | What to do |
|---|---|
| `ai` (Vercel AI SDK) | Not a service: it calls others. Wrap each provider or model it is given with `atomicunit.wrapAISDK(openai)`, and use what that returns. Each call is recorded under the provider it went to (anthropic, openai, google, ...). See `providers.md`. Don't also record its calls by hand. |
| `@anthropic-ai/claude-agent-sdk` (Claude Agent SDK) | Runs Claude Code, which makes the calls, so a wrapped Anthropic client doesn't see them. Use what `atomicunit.wrapClaudeAgent(query)` returns instead of `query`. Each turn is recorded under `anthropic`, by model, subagents included. See `providers.md`. Don't also record `total_cost_usd` by hand. |
| `@langchain/openai` (LangChain with OpenAI) | Makes its own clients. Wrap each model and embeddings once with `atomicunit.wrapLangChain(new ChatOpenAI({ … }))`. Pointed at another service with `baseURL`, name it: `wrapLangChain(model, { service: "deepseek" })`. See `providers.md`. |
| `@langchain/anthropic` (LangChain with Anthropic) | Makes its own clients. Wrap each model once with `atomicunit.wrapLangChain(new ChatAnthropic({ … }))`. See `providers.md`. |
| `@openai/agents` (OpenAI Agents SDK) | Uses OpenAI's client. Give it a wrapped one at startup: `setDefaultOpenAIClient(atomicunit.wrapOpenAI(new OpenAI()))`. One simple run was tried with 0.25.0; realtime and voice agents aren't measured. |
| `@mastra/core` (Mastra) | Give its agents a model of the Vercel AI SDK from a provider wrapped with `atomicunit.wrapAISDK`. One simple run was tried with 1.91.0. A model named as text, such as `openai/gpt-5.5`, isn't measured. |
