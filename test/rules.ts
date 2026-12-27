/**
 * The rules for an event, as docs/event-format.md describes them. This repository owns them: a receiver must accept
 * every event they accept. The tests apply them to what the SDK sends, because an event that is refused is lost.
 */
import {
  CURRENCY_PATTERN, DECIMAL_PATTERN, ID_PATTERN, MAX_METRICS_PER_EVENT, METRIC_PATTERN, MODEL_PATTERN, NAME_PATTERN, OPERATION_PATTERN, PROVIDER_PATTERN, STATES, WORD_PATTERN,
} from "../src/schema.js";
import { z } from "zod";

/** Strict: an unknown field refuses the event, so nothing can be sent that the format doesn't list. */
const id = z.string().regex(ID_PATTERN);
const quantity = z.union([z.number().finite().nonnegative().max(1e15), z.string().regex(DECIMAL_PATTERN)]);
const word = z.string().regex(WORD_PATTERN);

const state = z.enum(STATES).optional();

const base = {
  schema_version: z.literal(1),
  event_id: id,
  occurred_at: z.iso.datetime({ offset: true }),
  environment: z.enum(["production", "test"]),
  account_id: id.optional(), user_id: id.optional(), feature_id: id.optional(), activity_id: id.optional(),
  execution_id: id.optional(), parent_execution_id: id.optional(), agent_id: id.optional(), release_id: id.optional(),
  attribution: z.strictObject({ customer: state, user: state, feature: state, agent: state, activity: state }).optional(),
};
const provider = z.string().regex(PROVIDER_PATTERN);
const model = z.string().regex(MODEL_PATTERN);
const money = { amount: z.string().regex(DECIMAL_PATTERN), currency: z.string().regex(CURRENCY_PATTERN), source_id: id };

export const EventSchema = z.discriminatedUnion("event_type", [
  z.strictObject({
    ...base, event_type: z.literal("usage"), provider, model_id: model, operation: z.string().regex(OPERATION_PATTERN).optional(),
    usage: z.array(z.strictObject({ metric: z.string().regex(METRIC_PATTERN), quantity })).max(MAX_METRICS_PER_EVENT)
      .refine((u) => new Set(u.map((x) => x.metric)).size === u.length, "each metric may appear once"),
    usage_status: z.enum(["complete", "partial", "unknown"]).default("complete"),
    usage_status_reason: word.optional(),
    conditions: z.strictObject({
      service_tier: word.optional(), speed: word.optional(), inference_geo: word.optional(),
      platform: z.enum(["first_party", "other"]).optional(), billed: z.enum(["yes", "no", "uncertain"]).optional(),
      requests: z.number().int().min(2).max(1e9).optional(),
    }).default({}),
  }).refine((e) => e.usage.length > 0 || e.usage_status !== "complete", "complete usage needs at least one metric"),
  z.strictObject({ ...base, event_type: z.literal("cost"), provider, model_id: model.optional(), ...money }),
  z.strictObject({ ...base, event_type: z.literal("driver"), metric: z.string().regex(METRIC_PATTERN), quantity }),
  z.strictObject({ ...base, event_type: z.literal("activity"), activity_id: id, execution_id: id, outcome: z.enum(["completed", "failed"]) }),
  z.strictObject({ ...base, event_type: z.literal("revenue"), kind: z.enum(["payment", "refund", "fee"]), ...money }),
  z.strictObject({
    schema_version: base.schema_version, event_id: base.event_id, occurred_at: base.occurred_at, environment: base.environment,
    event_type: z.literal("name"), kind: z.enum(["account", "user", "feature", "agent"]), subject_id: id, name: z.string().regex(NAME_PATTERN),
  }),
]);

export const accepts = (e: unknown): unknown[] => EventSchema.safeParse(e).error?.issues ?? [];
