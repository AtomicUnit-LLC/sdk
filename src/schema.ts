/**
 * The event format, version 1, described in docs/event-format.md. This repository owns it; a receiver follows it.
 * Everything here is an allowlist: a field that is not listed is rejected.
 */

import type { AttributionState, Tracked } from "./policy.js";
export * from "./policy.js";

export { DEFAULT_ENDPOINT } from "./version.js";
export const SCHEMA_VERSION = 1;

/** Opaque identifiers. No "@" or spaces, so an email address or a person's name can't be used by accident. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:|-]{0,127}$/;
/** A name to show next to an id. No "@", so an email address is refused. Trimmed, with no control characters. */
export const NAME_PATTERN = /^(?=\S)[^\p{Cc}@]{0,119}[^\p{Cc}\s@]$/u;
/** Providers, e.g. "anthropic", "tavily". */
export const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** Exact model ids or SKUs, as the provider spells them (fine-tuned ids contain ":" and "/"). */
export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/;
/** The name of a call, such as `chat.completions.create`. */
export const OPERATION_PATTERN = /^[a-z0-9_.:]{1,80}$/;
/** A service tier, speed, region or reason. */
export const WORD_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
export const METRIC_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/** Non-negative decimal, at most 12 fractional digits. */
export const DECIMAL_PATTERN = /^\d{1,18}(\.\d{1,12})?$/;
export const CURRENCY_PATTERN = /^[A-Z]{3}$/;

export const MAX_BATCH_EVENTS = 200;
export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_METRICS_PER_EVENT = 20;

export type Environment = "production" | "test";
export type UsageStatus = "complete" | "partial" | "unknown";

/** Who and what a cost belongs to. All optional: a missing one is reported as unattributed, never guessed. */
export interface Dimensions {
  account_id?: string;
  user_id?: string;
  feature_id?: string;
  activity_id?: string;
  execution_id?: string;
  parent_execution_id?: string;
  agent_id?: string;
  release_id?: string;
}

export const DIMENSION_FIELDS = [
  "account_id", "user_id", "feature_id", "activity_id", "execution_id", "parent_execution_id", "agent_id", "release_id",
] as const satisfies readonly (keyof Dimensions)[];

interface BaseEvent extends Dimensions {
  schema_version: 1;
  event_id: string;
  occurred_at: string;
  environment: Environment;
  /** Why an enabled dimension has no id. Dimensions that are disabled are never mentioned. */
  attribution?: Partial<Record<Tracked, AttributionState>>;
}

export interface UsageQuantity {
  metric: string;
  /** Integer or decimal string. */
  quantity: number | string;
}

/** Facts about a call that change its price. Values are passed through as the provider reported them. */
export interface PricingConditions {
  service_tier?: string;
  speed?: string;
  inference_geo?: string;
  /** "first_party" when the provider's own API was called; list prices only apply there. */
  platform?: "first_party" | "other";
  /** "no": the provider documents this call as free. "uncertain": it can't be told from the response. */
  billed?: "yes" | "no" | "uncertain";
  /** How many requests this record adds up, if more than one. Where the price depends on a request's length, that is their average. */
  requests?: number;
}

export interface UsageEvent extends BaseEvent {
  event_type: "usage";
  provider: string;
  model_id: string;
  /** e.g. "messages.create" */
  operation?: string;
  usage: UsageQuantity[];
  /** Defaults to "complete". Anything else is shown as incomplete, never as zero. */
  usage_status?: UsageStatus;
  usage_status_reason?: string;
  conditions?: PricingConditions;
}

/** A measured monetary cost, for services that tell you the price. */
export interface CostEvent extends BaseEvent {
  event_type: "cost";
  provider: string;
  model_id?: string;
  amount: string;
  currency: string;
  /** Unique id of the charge in your system or the provider's; a repeat is ignored. */
  source_id: string;
}

/** A non-monetary quantity used to share out shared costs, e.g. compute seconds. */
export interface DriverEvent extends BaseEvent {
  event_type: "driver";
  metric: string;
  quantity: number | string;
}

/** The end of one execution. Attempts = completed + failed. */
export interface ActivityEvent extends BaseEvent {
  event_type: "activity";
  outcome: "completed" | "failed";
}

export interface RevenueEvent extends BaseEvent {
  event_type: "revenue";
  kind: "payment" | "refund" | "fee";
  /** Always positive; `kind` gives the direction. */
  amount: string;
  currency: string;
  /** e.g. the Stripe payment, refund or balance-transaction id. */
  source_id: string;
}

/** What to call a customer, user, feature or agent on screen. Kept apart from costs, so it can be changed or removed at any time. */
export interface NameEvent {
  schema_version: 1;
  event_id: string;
  occurred_at: string;
  environment: Environment;
  event_type: "name";
  kind: "account" | "user" | "feature" | "agent";
  subject_id: string;
  name: string;
}

/** What goes in the ledger. */
export type RecordedEvent = UsageEvent | CostEvent | DriverEvent | ActivityEvent | RevenueEvent;
export type AtomicUnitEvent = RecordedEvent | NameEvent;

/** Metric names used by the built-in adapters. Each token is counted under exactly one of them. */
export const METRICS = {
  inputUncached: "input_uncached_tokens",
  cacheRead: "input_cache_read_tokens",
  cacheWrite5m: "input_cache_write_5m_tokens",
  cacheWrite30m: "input_cache_write_30m_tokens",
  cacheWrite1h: "input_cache_write_1h_tokens",
  cacheWrite12h: "input_cache_write_12h_tokens",
  cacheWriteUnspecified: "input_cache_write_unspecified_tokens",
  inputAudio: "input_audio_tokens",
  output: "output_tokens",
  outputAudio: "output_audio_tokens",
  outputImage: "output_image_tokens",
  inputImage: "input_image_tokens",
} as const;

export type ResultStatus = "accepted" | "duplicate" | "conflict" | "rejected";

export interface EventResult {
  index: number;
  event_id: string | null;
  status: ResultStatus;
  code?: string;
  message?: string;
  /** Only for events accepted in this request: how they were priced. */
  receipt?: { pricing: "priced" | "partial" | "unpriced" | "not_applicable"; amount_usd: string | null; reasons: string[] };
}

export interface IngestResponse {
  environment: Environment;
  accepted: number;
  duplicates: number;
  rejected: number;
  results: EventResult[];
}
