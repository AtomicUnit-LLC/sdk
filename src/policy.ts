/**
 * The reporting policy: what an application may send about each dimension. The SDK applies it before anything is queued.
 * A receiver can apply it again to what arrives, from the POLICY_HEADER.
 */

/** named: id and name. anonymous: an opaque id only. disabled: nothing at all. */
export type Mode = "named" | "anonymous" | "disabled";

/** The optional dimensions, and the field that carries each one's id. */
export const TRACKED = { customer: "account_id", user: "user_id", feature: "feature_id", agent: "agent_id", activity: "activity_id" } as const;
export type Tracked = keyof typeof TRACKED;
export const TRACKED_KEYS = Object.keys(TRACKED) as Tracked[];

export type Modes = Record<Tracked, Mode>;
export interface ReportingPolicy extends Modes {
  /** Which version of the policy in AtomicUnit this is. */
  revision: number;
}

export const RECOMMENDED: Modes = { customer: "anonymous", user: "anonymous", feature: "named", agent: "named", activity: "named" };
export const PRODUCT_ONLY: Modes = { customer: "disabled", user: "disabled", feature: "disabled", agent: "disabled", activity: "disabled" };

/**
 * Why an enabled dimension has no id. "not_applicable": the app said there is none (it passed null). The others mean it
 * couldn't be determined. With no id and no state, it was never set.
 */
export const STATES = ["not_applicable", "invalid_id", "readable_id", "no_customer"] as const;
export type AttributionState = (typeof STATES)[number];

const isMode = (v: unknown): v is Mode => v === "named" || v === "anonymous" || v === "disabled";

/** A complete, valid policy, or null. A policy that can't be fully understood is never partly applied. */
export function readPolicy(value: unknown): ReportingPolicy | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!Number.isInteger(v.revision) || (v.revision as number) < 1 || !TRACKED_KEYS.every((d) => isMode(v[d]))) return null;
  return { revision: v.revision as number, customer: v.customer as Mode, user: v.user as Mode, feature: v.feature as Mode, agent: v.agent as Mode, activity: v.activity as Mode };
}

const LETTER: Record<Mode, string> = { named: "n", anonymous: "a", disabled: "d" };
const MODE: Record<string, Mode> = { n: "named", a: "anonymous", d: "disabled" };

/** Five letters in the order of TRACKED, e.g. "aannn" for the recommended policy. */
export const encodeModes = (m: Modes): string => TRACKED_KEYS.map((d) => LETTER[m[d]]).join("");
export function decodeModes(text: string | null | undefined): Modes | null {
  if (!text || !/^[nad]{5}$/.test(text)) return null;
  return Object.fromEntries(TRACKED_KEYS.map((d, i) => [d, MODE[text[i]!]])) as Modes;
}

/** Sent with every batch, so AtomicUnit can show which policy an app is really running. */
export const POLICY_HEADER = "atomicunit-policy";

/** An id this SDK made with the application's secret. Any other id is the application's own, however random it looks. */
export const isPseudonym = (id: string): boolean => /^p_[A-Za-z0-9_-]{22}$/.test(id);

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const GENERATED = new RegExp(`^(?:(?:evt|run|name)_${UUID}|validator_${UUID}(?:_\\d{1,3})?)$`);
/** An event, run or charge id that can't contain anything from the application: made up at random, or a pseudonym. */
export const isMadeUp = (id: string): boolean => GENERATED.test(id) || isPseudonym(id);
/** The application's own event, run and charge ids can contain a customer's or user's id, so they are sent as they are only if both are. */
export const keepsReferences = (m: Modes): boolean => m.customer === "named" && m.user === "named";
