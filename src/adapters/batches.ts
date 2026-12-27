import type { Attribution } from "../context.js";
import type { AdapterHost } from "./types.js";

/**
 * Batches are charged once they end, often hours later and in another process. So what a batch used is recorded where
 * the application learns it, under an id made from the batch's own: however many processes see it, it counts once.
 */
interface Batches {
  /** Who a batch begun in this process is for. */
  startedBy: Map<string, Attribution>;
  endedAt: Map<string, Date>;
  recorded: Map<string, true>;
}

/** Kept for the AtomicUnit client, not the provider's: an app may make a new one of those for every request. */
const all = new WeakMap<AdapterHost, Batches>();

export function batchesOf(host: AdapterHost): Batches {
  let b = all.get(host);
  if (!b) all.set(host, (b = { startedBy: new Map(), endedAt: new Map(), recorded: new Map() }));
  return b;
}

/** Forgets the oldest, so a process that runs for months doesn't grow. */
export function keep<T>(map: Map<string, T>, id: string, value: T): void {
  if (!map.has(id) && map.size >= 10_000) map.delete(map.keys().next().value!);
  map.set(id, value);
}

/** The start of every event id made from a batch's. */
export const BATCH_EVENT = "batch.";
export const batchEventId = (provider: string, batch: string, part?: number): string => `${BATCH_EVENT}${provider}.${batch}${part === undefined ? "" : `.${part}`}`;
