import type { Attribution } from "../context.js";
import { METRICS, WORD_PATTERN, type UsageQuantity } from "../schema.js";
import { count, isStream, mayHaveBeenBilled, tapStream, wrapMethod } from "./observe.js";
import type { AdapterHost, WrapOptions } from "./types.js";

/**
 * How a service's client is watched, if it says, in the answer or the request, what a call used. Each call is watched
 * at one place: where the client's methods use each other, only the innermost, so nothing is counted twice and a helper
 * that makes several calls isn't counted once. What an answer doesn't say is recorded as unknown, never estimated.
 */

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
export const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
export const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
/** Cloud model names can hold the owner's account or project: "arn:aws:bedrock:us-east-1:123456789012:…/model". */
export const lastPart = (v: string | undefined): string | undefined => v?.split("/").at(-1) || undefined;

export interface Used {
  usage?: UsageQuantity[];
  /** Instead of usage: what the service says the call cost, in US dollars. */
  cost?: number;
  modelId?: string | undefined;
  tier?: string | undefined;
  /** Why the usage isn't complete. Without any usage the amount is unknown. */
  missing?: string;
}
export interface Call {
  provider: string;
  operation: string;
  modelId?: string | undefined;
  /** What the answer, or a stream's last word, says was used. Several: one record each. Null: nothing was charged. */
  read(answer: Obj): Used | Used[] | null;
  /** For streams: takes from an event what `read` needs. True once the final totals are in. */
  event?(event: Obj, seen: Obj): boolean;
  /** Why a stream that was read to its end can be without totals. */
  withoutTotals?: string;
  /** Asks about something already charged, so a failure costs nothing. */
  asks?: true;
}

export const metric = (name: string, quantity: unknown): UsageQuantity[] => (count(quantity) > 0 ? [{ metric: name, quantity: count(quantity) }] : []);
/** Operations are lowercase: "generateContent" is sent as "generate_content". */
const snake = (s: string): string => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
export const unknown = (missing: string): Used => ({ missing });

export function observe(resource: unknown, method: string, host: AdapterHost, begin: (args: unknown[]) => Call | null, { streamIn = (answer: unknown): unknown => answer, answersCallback = false } = {}): boolean {
  return wrapMethod(resource, method, host, (args) => {
    const call = begin(args);
    if (!call) return undefined;
    const context: Attribution = host.context();
    const at = new Date();
    const report = (found: Used | Used[] | null) => {
      for (const u of found === null ? [] : Array.isArray(found) ? found : [found]) {
        const modelId = u.modelId ?? call.modelId ?? "unknown";
        if (u.cost !== undefined) host.cost({ provider: call.provider, modelId, amount: u.cost }, context, at);
        else {
          const usage = u.usage ?? [];
          host.emit({
            provider: call.provider, modelId, operation: snake(call.operation), usage, status: !usage.length ? "unknown" : u.missing ? "partial" : "complete",
            ...(!usage.length || u.missing ? { reason: u.missing ?? "no_usage_in_response" } : {}), conditions: u.tier && WORD_PATTERN.test(u.tier) ? { service_tier: u.tier } : {},
          }, context, at);
        }
      }
    };
    return {
      result(data) {
        const stream = streamIn(data);
        if (!call.event || !isStream(stream)) return report(call.read(obj(data)));
        const seen: Obj = {};
        let begun = false;
        let final = false;
        let toEnd = false;
        tapStream(stream, (e) => {
          begun = true;
          if (call.event!(obj(e), seen)) final = true;
        }, (err, all) => {
          toEnd = all === true;
          if (final) report(call.read(seen));
          // A stream can fail before anything was done, such as on a refused key.
          else if (begun || err === undefined || mayHaveBeenBilled(err)) report({ modelId: str(seen.model), missing: toEnd && call.withoutTotals ? call.withoutTotals : "stream_interrupted" });
        });
      },
      error(err) {
        if (!call.asks && mayHaveBeenBilled(err)) report(unknown("cancelled_or_timed_out"));
      },
      raw: () => report(unknown("raw_response")),
    };
  }, answersCallback);
}

/** A call that costs money and whose answer doesn't say how much: it shows as a gap. */
export const gap = (provider: string, operation: string, modelId?: string): Call => ({ provider, operation, modelId, read: () => unknown("unsupported_endpoint") });

/** Runs `then` on what a method gives, for clients that make a new object on every call, such as `index(name)`. */
export function onCall(target: unknown, name: string, host: AdapterHost, then: (value: unknown, args: unknown[]) => void): boolean {
  const holder = obj(target);
  const original = holder[name];
  if (typeof original !== "function") return false;
  if (DONE.get(original) === host) return true;
  const replaced = function (this: unknown, ...args: unknown[]): unknown {
    const value: unknown = Reflect.apply(original, this, args);
    try {
      then(value, args);
    } catch {
      // Observation must never affect the application.
    }
    return value;
  };
  DONE.set(replaced, host);
  Object.defineProperty(holder, name, { value: replaced, writable: true, configurable: true, enumerable: false });
  return true;
}

/** `withOptions()` gives a new client with methods of its own. Whatever is done to the first is done to each copy, and to copies of those. */
export function onCopies(client: unknown, host: AdapterHost, instrument: (copy: unknown) => void): void {
  try {
    onCall(client, "withOptions", host, instrument);
  } catch {
    // A client that can't be changed further is still watched itself.
  }
}
/** The copy may talk to another address, and what the application said of the first address isn't true of that one. */
export const optionsForCopy = (client: unknown, copy: unknown, opts: WrapOptions): WrapOptions => (obj(client).baseURL === obj(copy).baseURL ? opts : {});
/** Which client already watches a method or getter, so that wrapping again adds nothing. */
const DONE = new WeakMap<object, AdapterHost>();

/** Runs `then` on what a getter gives, each time, for clients that make a new object on every access. */
export function onGet(target: unknown, name: string, host: AdapterHost, then: (value: unknown) => void): boolean {
  if (!target || typeof target !== "object") return false;
  let at: object | null = target;
  while (at && !Object.getOwnPropertyDescriptor(at, name)) at = Object.getPrototypeOf(at) as object | null;
  const get = at && Object.getOwnPropertyDescriptor(at, name)!.get;
  if (!get) return false;
  if (DONE.get(get) === host) return true;
  const replaced = function (this: unknown): unknown {
    const value: unknown = get.call(this);
    try {
      then(value);
    } catch {
      // Observation must never affect the application.
    }
    return value;
  };
  DONE.set(replaced, host);
  Object.defineProperty(target, name, { configurable: true, enumerable: false, get: replaced });
  return true;
}

/** How many addresses a "to" holds. Nothing of them is kept. In `"Doe, Jane" <jane@x.test>` the quoted comma isn't a separator. */
export function addresses(v: unknown): number {
  if (Array.isArray(v)) return v.reduce((n: number, x) => n + addresses(x), 0);
  if (typeof v === "string") return v.replace(/"[^"]*"/g, "").split(",").filter((x) => x.trim()).length;
  return v && typeof v === "object" ? 1 : 0;
}
export const recipients = (m: Obj, ...fields: string[]): number => fields.reduce((n, f) => n + addresses(m[f]), 0);
export const sent = (n: number): Used => ({ usage: metric("emails_sent", n) });
