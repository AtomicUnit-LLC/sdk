import { AsyncLocalStorage } from "node:async_hooks";
import type { Identity } from "./identity.js";
import { STATES, TRACKED, TRACKED_KEYS, type AttributionState, type Tracked } from "./policy.js";
import { ID_PATTERN, type Dimensions } from "./schema.js";

/**
 * Attribution as application code gives it. Pass `null` where there is none, such as the user of a nightly job: it clears
 * an inherited value and is reported as "not applicable". Leave a field out and it is inherited.
 */
export interface AttributionContext {
  accountId?: string | number | null;
  userId?: string | number | null;
  featureId?: string | null;
  agentId?: string | null;
  releaseId?: string | null;
  /** The customer's name as people know it. Sent only if the policy names customers. Never an email address. */
  accountName?: string | null;
  /** The person's name. Sent only if the policy names users. Never an email address. */
  userName?: string | null;
  /** For agents your users create and name. Agents that are fixed in code go in `agentNames`. */
  agentName?: string | null;
}

export interface ActivityOptions extends AttributionContext {
  activityId: string;
}

/** A plain object, safe to put in a queue payload. Holds only what the policy allows. */
export type SerializedContext = Dimensions & { v: 1 | 2; states?: Partial<Record<Tracked, AttributionState>> };

/**
 * `ids` has been through the policy and is all that can leave the process. `raw` is what the application gave, kept in
 * memory only, to notice a change of customer and to keep these ids out of other fields.
 */
export interface Attribution {
  ids: Dimensions;
  states: Partial<Record<Tracked, AttributionState>>;
  raw: { account_id?: string; user_id?: string };
  /** The AtomicUnit client whose policy `ids` went through. Another client applies its own again. */
  owner?: object;
}

const GIVEN = { customer: "accountId", user: "userId", feature: "featureId", agent: "agentId" } as const;

/** One store per process: contexts never leak between concurrent requests, and there is no "current user" global. */
const KEY = Symbol.for("atomicunit.context.v2");
const globals = globalThis as unknown as Record<symbol, AsyncLocalStorage<Attribution> | undefined>;
// Kept on globalThis because bundlers can load this module more than once in one process.
export const storage: AsyncLocalStorage<Attribution> = (globals[KEY] ??= new AsyncLocalStorage<Attribution>());

const EMPTY: Attribution = { ids: {}, states: {}, raw: {} };
export const current = (): Attribution => storage.getStore() ?? EMPTY;

export function cleanId(value: unknown): string | undefined {
  const s = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
  return typeof s === "string" && ID_PATTERN.test(s) ? s : undefined;
}

/** Puts one dimension through the policy. `value` is what the application gave. */
export function assign(next: Attribution, dimension: Tracked, value: unknown, identity: Identity, onInvalid: (field: string) => void, field: string): void {
  const key = TRACKED[dimension];
  delete next.ids[key];
  delete next.states[dimension];
  const raw = value === null ? undefined : cleanId(value);
  if (key === "account_id" || key === "user_id") {
    delete next.raw[key];
    if (raw !== undefined) next.raw[key] = raw;
  }
  if (identity.modes[dimension] === "disabled") return;
  if (value === null) next.states[dimension] = "not_applicable";
  else if (raw === undefined) {
    next.states[dimension] = "invalid_id";
    onInvalid(field);
  } else {
    const out = identity.resolve(dimension, raw, next.raw.account_id);
    if ("id" in out) next.ids[key] = out.id;
    else next.states[dimension] = out.state;
  }
}

/**
 * The parent's attribution with the given changes. Moving to a different customer drops the inherited user, because
 * that user belongs to the previous customer.
 */
export function derive(parent: Attribution, ctx: AttributionContext, identity: Identity, onInvalid: (field: string) => void): Attribution {
  const next: Attribution = { ids: { ...parent.ids }, states: { ...parent.states }, raw: { ...parent.raw } };
  // Customer first: a user's id can depend on it.
  for (const dimension of ["customer", "user", "feature", "agent"] as const) {
    const value = ctx[GIVEN[dimension]];
    if (value !== undefined) assign(next, dimension, value, identity, onInvalid, GIVEN[dimension]);
  }
  if (ctx.releaseId !== undefined) {
    delete next.ids.release_id;
    const id = cleanId(ctx.releaseId);
    if (id !== undefined) next.ids.release_id = id;
    else if (ctx.releaseId !== null) onInvalid("releaseId");
  }
  if (ctx.accountId !== undefined && ctx.userId === undefined) {
    const [was, now] = [parent.ids.account_id, next.ids.account_id];
    // After a queue only the id that was sent is known.
    const same = (parent.raw.account_id === next.raw.account_id && was === now) || (parent.raw.account_id === undefined && now !== undefined && was === now);
    if (!same) {
      delete next.ids.user_id;
      delete next.raw.user_id;
      delete next.states.user;
    }
  }
  return next;
}

/**
 * Context set through another AtomicUnit client in the same process, put through this client's policy. Customer and user
 * ids are worked out again from what the application gave; anything else this policy wouldn't send is left out.
 */
export function adopt(a: Attribution, identity: Identity): Attribution {
  const out = deserialize(serialize(a), identity);
  for (const dimension of ["customer", "user"] as const) {
    const key = TRACKED[dimension];
    const raw = a.raw[key];
    if (raw !== undefined) assign(out, dimension, raw, identity, () => {}, dimension);
  }
  return out;
}

export function serialize(a: Attribution): SerializedContext {
  return { v: 2, ...a.ids, ...(Object.keys(a.states).length ? { states: a.states } : {}) };
}

/**
 * Reads a saved context back, keeping only known fields with valid values, and applies the policy again: it may have
 * changed while the job waited. Version 1 was saved by SDK 0.3 or earlier and holds the application's own ids.
 */
export function deserialize(value: unknown, identity: Identity): Attribution {
  const out: Attribution = { ids: {}, states: {}, raw: {} };
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return out;
    }
  }
  if (!raw || typeof raw !== "object") return out;
  const saved = raw as Record<string, unknown>;
  if (saved.v !== 1 && saved.v !== 2) return out;
  for (const dimension of TRACKED_KEYS) {
    const id = cleanId(saved[TRACKED[dimension]]);
    const state = (saved.states as Record<string, unknown> | undefined)?.[dimension];
    if (saved.v === 1) {
      if (id !== undefined) assign(out, dimension, id, identity, () => {}, dimension);
    } else if (identity.modes[dimension] === "disabled") continue;
    else if (id !== undefined) {
      if (identity.maySend(dimension, id)) out.ids[TRACKED[dimension]] = id;
      else out.states[dimension] = "readable_id";
    } else if (STATES.includes(state as AttributionState)) out.states[dimension] = state as AttributionState;
  }
  for (const field of ["execution_id", "parent_execution_id", "release_id"] as const) {
    const id = cleanId(saved[field]);
    if (id === undefined || (field === "parent_execution_id" && !identity.keepsHierarchy)) continue;
    const kept = field === "release_id" ? id : identity.carried(id);
    if (kept !== undefined) out.ids[field] = kept;
  }
  return out;
}
