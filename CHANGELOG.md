# Changelog

## 0.9.13

New `wrapClaudeAgent`, for the Claude Agent SDK. Its calls are made by Claude Code, a program of its own, so none were recorded, also with a wrapped Anthropic client. Each turn is now recorded by model, subagents included, and what a resumed session used before isn't counted again. If your app records its `total_cost_usd` or tokens by hand, remove that when you wrap it, or they count twice.

New `wrapLangChain`, for `ChatOpenAI`, `AzureChatOpenAI`, `ChatAnthropic` and `OpenAIEmbeddings`. LangChain makes its own clients, so its calls weren't recorded, and nothing said so. Models made from a wrapped one with `bindTools()` or by an agent are measured too.

The checking script now fails if an app uses either of them and nothing is wrapped, unless the app records usage by hand, and if LangChain is given a model as text.

Google searches made by Gemini are counted as Google charges them: repeated and empty ones no longer count, and with Gemini 2.5 and older a prompt that searched counts once. Counts can go down. Google's answers don't list every search it charges for, so the count can still be too low; the guide says so now.

The checking script now notices services called by their address, without their package, such as with `fetch`. Those calls aren't measured, and nothing said so. It asks about them, and doesn't fail: record them by hand, or list the service in `atomicunit.json` with a reason.

Pictures and videos that come with posts read from X are counted, as `media_read`. X charges for each, once a day, if a request asks for `attachments.media_keys`. They weren't counted, so those costs were too low. Totals can go up.

AtomicUnit now has list prices for Tavily, Linkup, ElevenLabs, Amazon Polly and turbopuffer's queries too, so these no longer need a price from you, unless you pay something else.

The guide says how to measure the OpenAI Agents SDK and Mastra, which need nothing new, and no longer says that AtomicUnit has no list prices for OpenAI's images, transcription and speech.

## 0.9.12

New with `wrapOpenAI` and `wrapAnthropic`: OpenAI images, transcription, translation, speech of `tts-1` and `tts-1-hd`, and batches, and Anthropic message batches. They were shown as not measured, or for translation not at all. Where OpenAI's answer doesn't say what was used, they still are. A batch is recorded when the app asks for its result, no longer when it starts. If your app reports any of these by hand, remove that, or they count twice. AtomicUnit has OpenAI's list prices for them.

The event format has a new optional condition, `requests`, for records that add up a batch, and a batch has the same `event_id` in every process.

New with `wrap`: Browserbase, Mapbox and X, the last with `twitter-api-v2` or X's own `@xdevplatform/xdk`. An app that reports these by hand can keep doing so; replace that with `wrap` or leave it, never both.

AtomicUnit now has list prices for the Gemini API, Mistral, Groq, Together, Fireworks, DeepSeek, Cerebras, Cohere and Voyage too, so most of their models no longer need a price from you.

From 12 January 2027 Google charges for writing to the cache on Gemini 4 models. Its answers don't say how many tokens were written, so the SDK can't record them, and those costs can be too low.

Copies of a wrapped client made with `withOptions()` are now wrapped too, for every client that has it. Their calls weren't recorded, and nothing said so. An app that wraps its copies itself can keep doing so: nothing counts twice. If your app reports such calls by hand, remove that. Totals can go up, because calls that were missing now count.

New diagnostic `call_not_followed`, also printed once: a provider's package answered in a way the SDK can't follow, such as after an update, so the call isn't recorded. Until now that was silent.

The guide asks the coding agent for short comments where it adds AtomicUnit: what it is for, what it never sends, and that a call made without it isn't measured.

## 0.9.11

Fixed: with `openai` 7.80 and later, streamed chat completions weren't recorded, nor shown as not measured. That includes services called through OpenAI's client, such as DeepSeek and Fireworks. Calls missed before can't be added afterwards. Nothing else changes, and no code has to.

## 0.9.10

The license is now the Functional Source License, FSL-1.1-MIT, instead of MIT: use in your own applications stays free, a competing product isn't allowed, and each version becomes MIT two years after its release. The SDK measures and sends as before.

## 0.9.9

This changelog starts here. The SDK reads only keys that start with `atomicunit_` and settings that start with `ATOMICUNIT_`, and is created with `createAtomicUnit`. An app on an earlier version that uses other names needs a new key from AtomicUnit's Setup and the `ATOMICUNIT_` settings before it upgrades. Otherwise the SDK measures and sends as before.

What the SDK sends, and what stays compatible between versions, is now described in `docs/event-format.md` in the repository.
