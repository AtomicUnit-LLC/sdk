# The event format

What the SDK sends, and what a receiver must accept. This repository owns the format: AtomicUnit follows it like any other receiver. The types, patterns and limits are in [`src/schema.ts`](../src/schema.ts), which apps can import as `@atomicunit/sdk/schema`. The exact rules are in [`test/rules.ts`](../test/rules.ts), and there is an example of every event in [`event-examples.json`](event-examples.json). The tests hold them to each other.

Apps that don't use Node.js report calls in a simpler way, described in [`guide/references/http.md`](../guide/references/http.md). That is an interface of AtomicUnit, not part of this format.

## The request

`POST <endpoint>/api/v1/events`, where the endpoint is `https://www.atomicunit.io` unless the app sets `ATOMICUNIT_ENDPOINT`.

| Header | |
|---|---|
| `authorization` | `Bearer` and the key |
| `content-type` | `application/json` |
| `user-agent` | `atomicunit-sdk-node/` and the SDK's version |
| `atomicunit-policy` | The policy's revision, a space, and a letter each for customer, user, feature, agent and activity: `n` named, `a` anonymous, `d` disabled. `7 aannn`, or `0 ddddd` without a policy |

The body is `{"events": [ … ]}` with at most 200 events. The SDK splits a batch larger than 256 KB. Redirects aren't followed.

## Every event

| Field | |
|---|---|
| `schema_version` | `1` |
| `event_id` | Unique. A resend has the same id and must be counted once |
| `occurred_at` | ISO 8601 with a time zone |
| `environment` | `production` or `test` |
| `event_type` | One of the types below |

All but `name` can also have `account_id`, `user_id`, `feature_id`, `activity_id`, `execution_id`, `parent_execution_id`, `agent_id` and `release_id`, and `attribution`: for `customer`, `user`, `feature`, `agent` or `activity`, why there is no id (`not_applicable`, `invalid_id`, `readable_id`, `no_customer`).

| Type | What it is | Its fields; those with `?` can be missing |
|---|---|---|
| `usage` | What one call used | `provider`, `model_id`, `operation?`, `usage` (a list of `metric` and `quantity`, at most 20, each metric once), `usage_status?` (`complete` if missing, `partial`, `unknown`), `usage_status_reason?`, `conditions?` (`service_tier?`, `speed?`, `inference_geo?`, `platform?`, `billed?`, `requests?`) |
| `cost` | What one call cost, where the service says so | `provider`, `model_id?`, `amount`, `currency`, `source_id` |
| `driver` | A quantity without a price | `metric`, `quantity` |
| `activity` | How one execution ended | `activity_id`, `execution_id`, `outcome` (`completed`, `failed`) |
| `revenue` | A payment | `kind` (`payment`, `refund`, `fee`), `amount`, `currency`, `source_id` |
| `name` | What to call an id on screen | `kind` (`account`, `user`, `feature`, `agent`), `subject_id`, `name` |

`requests` is how many requests a record adds up, if more than one: a batch is one record. Where a price depends on the length of a request, use the average, never the total.

A batch that several processes look at has the same `event_id` in each, starting with `batch.`, but may differ in who it is for. The first one counts.

Amounts are decimals written as text, never negative. Quantities are numbers or such decimals. `complete` usage has at least one metric. Usage that isn't known is `unknown` or `partial`, and must never be shown as zero.

A field that isn't listed here refuses its event.

## The answer

`200` with `environment`, `accepted`, `duplicates`, `rejected` and `results`. Each result has `index`, `event_id`, `status` (`accepted`, `duplicate`, `conflict`, `rejected`) and, where it applies, `code`, `message` and `receipt`. One bad event doesn't hold back the others.

On `408`, `429` and `5xx` the SDK tries again, at most twice, and reads `retry-after`. After `401` or `403` it stops sending for a minute. Anything else drops the batch. Nothing in an answer can change what the SDK sends or does beyond that.

## Compatibility

Apps upgrade when they like, or never, so every released version is in use for years.

- **A receiver accepts every event that any released version can send.** Within version 1 nothing is removed, renamed, made required or given another meaning, and no limit gets tighter.
- **The receiver goes first.** A new optional field, value or event type is added here and accepted by AtomicUnit before a version of the SDK that sends it is released. Otherwise those events are refused and lost.
- **Anything else is a new format,** with another `schema_version` and address. Version 1 goes on working beside it.
- **An answer may get new fields.** The SDK ignores those it doesn't know.
- **Examples are only added.** The tests check that all in `event-examples.json` are still accepted. Never edit or remove one that has been released.

For the package itself: the methods and options in [`guide/references/sdk.md`](../guide/references/sdk.md), the package's exports, the `ATOMICUNIT_` settings and the way anonymous ids are made are its public interface. A change that breaks an app needs a new major version, or before 1.0 a new minor one, and the changelog says what to do. How anonymous ids are made never changes for an existing app: its customers' history would start again.
