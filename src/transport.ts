import { BATCH_EVENT } from "./adapters/batches.js";
import type { Diagnostics } from "./diagnostics.js";
import { MAX_BATCH_EVENTS, MAX_BODY_BYTES, POLICY_HEADER, type AtomicUnitEvent, type IngestResponse } from "./schema.js";

export interface TransportOptions {
  url: string;
  key: string;
  fetch: typeof fetch;
  diagnostics: Diagnostics;
  /** Runs work after the response is sent, e.g. Next.js `after`. */
  background?: (task: () => Promise<void>) => void;
  /** The host ends timers and requests with the request that started them (Cloudflare Workers). Nothing is then shared but the queue. */
  perRequest?: boolean;
  maxQueue: number;
  flushIntervalMs: number;
  timeoutMs: number;
  maxRetries: number;
  userAgent: string;
  /** The reporting policy in force, for the POLICY_HEADER. */
  policy: string;
  /** Dry run: show each request and send nothing. */
  show?: (request: string) => void;
}

/** How long to stop sending after the service refuses the key. */
const KEY_REJECTED_PAUSE_MS = 60_000;
/** More than this many requests at once never helps; while the service hangs, events wait in the queue instead. */
const MAX_REQUESTS = 10;
/** A full batch's answer is far smaller. Anything longer is not read. */
const MAX_ANSWER_BYTES = 1024 * 1024;
/** How long flush() may keep an application waiting. */
const FLUSH_MS = 5_000;

type Outcome = { kind: "ok"; body: IngestResponse | null } | { kind: "retry"; afterMs?: number; why: string; limited: boolean } | { kind: "fatal"; status: number };

/**
 * Sends events in the background. Memory, batch size, time and retries are all bounded, and nothing here ever
 * throws into the application. Delivery is best effort: a process killed mid-flight loses what it had queued.
 */
export class Transport {
  private queue: AtomicUnitEvent[] = [];
  /** Each request, with the number of the first event in it and how many it holds. */
  private inFlight = new Map<Promise<void>, [first: number, size: number]>();
  /** Events ever queued, and ever taken from the queue. The queue is first in, first out. */
  private added = 0;
  private taken = 0;
  /** Events in requests that haven't ended. They are still in memory, so they count towards maxQueue. */
  private sending = 0;
  /** Events are due, but MAX_REQUESTS are already under way. */
  private waiting = false;
  private timer: NodeJS.Timeout | undefined;
  private backgroundPending = false;
  private pausedUntil = 0;

  constructor(private readonly o: TransportOptions) {}

  get queued(): number {
    return this.queue.length;
  }

  enqueue(event: AtomicUnitEvent): void {
    if (this.queue.length + this.sending >= this.o.maxQueue) {
      this.o.diagnostics.dropped++;
      this.o.diagnostics.report("queue_full", "The event queue is full; new events are being dropped.", 1);
      return;
    }
    this.queue.push(event);
    this.added++;
    if (this.o.perRequest) return this.handOver();
    this.scheduleBackground();
    if (this.queue.length >= MAX_BATCH_EVENTS) this.drain();
    else this.schedule();
  }

  /**
   * Every event brings a task of its own, in its own request: one that another request started may never run. The first
   * to wake sends all there is, so the others usually find nothing left.
   */
  private handOver(): void {
    try {
      const r = this.o.background?.(() => this.sendQueued(this.o.flushIntervalMs)) as unknown;
      if (r instanceof Promise) r.catch(() => {});
    } catch {
      // Outside a request. The event waits for the next one.
    }
  }

  /** Sends what is queued, waiting only for work of its own. Never rejects. */
  private async sendQueued(afterMs: number, mine = { open: 0 }): Promise<void> {
    try {
      if (afterMs > 0) await new Promise<void>((r) => void setTimeout(r, afterMs));
      while (this.queue.length && this.pausedUntil <= Date.now()) {
        const batch = this.queue.splice(0, MAX_BATCH_EVENTS);
        this.taken += batch.length;
        mine.open = batch.length;
        await this.deliver(batch);
        mine.open = 0;
      }
    } catch {
      // The request ended first, or there is none.
    }
  }

  private scheduleBackground(): void {
    if (!this.o.background || this.backgroundPending) return;
    try {
      this.backgroundPending = true;
      const r = this.o.background(async () => {
        this.backgroundPending = false;
        await this.flush();
      }) as unknown;
      // A background function that fails must not end the process.
      if (r instanceof Promise) r.catch(() => {});
    } catch {
      // Outside a request (a script, a build step) there is nothing to attach to; the timer still delivers.
      this.backgroundPending = false;
    }
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.drain();
    }, this.o.flushIntervalMs);
    // Never keep the application's process alive.
    this.timer.unref?.();
  }

  private drain(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const pause = this.pausedUntil - Date.now();
    if (pause > 0) {
      // The key was refused a moment ago. Events wait, within maxQueue, and are tried again afterwards.
      if (this.queue.length) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.drain();
        }, pause);
        this.timer.unref?.();
      }
      return;
    }
    while (this.queue.length && this.inFlight.size < MAX_REQUESTS) {
      const batch = this.queue.splice(0, MAX_BATCH_EVENTS);
      const first = this.taken + 1;
      this.taken += batch.length;
      this.sending += batch.length;
      const request = this.deliver(batch).catch(() => {}).then(() => {
        this.inFlight.delete(request);
        this.sending -= batch.length;
        if (this.waiting) this.drain();
      });
      this.inFlight.set(request, [first, batch.length]);
    }
    this.waiting = this.queue.length > 0;
  }

  /**
   * Sends everything queued so far and waits for it, but not for events queued later, and not for longer than
   * `timeoutMs`. What isn't confirmed by then may still arrive if the process goes on. Never rejects.
   */
  async flush(timeoutMs: number = FLUSH_MS): Promise<void> {
    const limitMs = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : FLUSH_MS;
    if (this.o.perRequest) return this.flushOwn(limitMs);
    const upTo = this.added;
    this.drain();
    const ours = () => [...this.inFlight].filter(([, [first]]) => first <= upTo).map(([request]) => request);
    if (!ours().length) return;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<true>((r) => {
      // Holds the process open while it is being waited for; nothing else here does.
      timer = setTimeout(() => r(true), limitMs);
    });
    const all = (async () => {
      // Each request that ends starts the next. While the key is refused, nothing more is sent for now.
      for (let mine = ours(); mine.length; mine = ours()) {
        await Promise.all(mine);
        if (this.taken < upTo && this.pausedUntil > Date.now()) return;
      }
    })();
    const gaveUp = await Promise.race([all, late]);
    clearTimeout(timer);
    let open = Math.max(0, upTo - this.taken);
    for (const [first, size] of this.inFlight.values()) if (first <= upTo) open += Math.min(size, upTo - first + 1);
    if (gaveUp && open) this.late(open);
  }

  private late(open: number): void {
    this.o.diagnostics.report("flush_timeout", `AtomicUnit didn't answer in time, so ${open} event(s) may be lost if this process ends now. Your application is unaffected.`, open);
  }

  /** flush() where requests can't wait for each other. What another request is already sending isn't waited for. */
  private async flushOwn(limitMs: number): Promise<void> {
    if (!this.queue.length) return;
    const mine = { open: 0 };
    let timer: NodeJS.Timeout | undefined;
    try {
      const limit = new Promise<true>((r) => {
        timer = setTimeout(() => r(true), limitMs);
      });
      const gaveUp = await Promise.race([this.sendQueued(0, mine), limit]);
      if (gaveUp && mine.open + this.queue.length) this.late(mine.open + this.queue.length);
    } catch {
      // Outside a request there are no timers.
    } finally {
      clearTimeout(timer);
    }
  }

  private async deliver(events: AtomicUnitEvent[]): Promise<void> {
    const body = JSON.stringify({ events });
    if (Buffer.byteLength(body) > MAX_BODY_BYTES && events.length > 1) {
      const half = Math.ceil(events.length / 2);
      await this.deliver(events.slice(0, half));
      await this.deliver(events.slice(half));
      return;
    }
    if (this.o.show) return this.o.show(this.describe(events.length, body));
    const { diagnostics } = this.o;
    for (let attempt = 0; ; attempt++) {
      // A resend carries the same event ids, so the service counts each event once.
      const out = await this.post(body);
      if (out.kind === "ok") {
        // A batch that another process recorded first, for somebody else or in another run, is only a repeat.
        const bad = (Array.isArray(out.body?.results) ? out.body.results : []).filter((r) => r?.status === "rejected" || (r?.status === "conflict" && !events[r.index ?? -1]?.event_id.startsWith(BATCH_EVENT)));
        diagnostics.delivered += events.length - bad.length;
        diagnostics.rejected += bad.length;
        diagnostics.lastDeliveredAt = new Date().toISOString();
        const first = bad[0];
        if (first) diagnostics.report(first.code === "environment_mismatch" ? "environment_mismatch" : "event_rejected", `AtomicUnit refused ${bad.length} event(s): ${plain(first.code ?? first.status)}${first.message ? ` (${plain(first.message)})` : ""}`, bad.length);
        return;
      }
      if (out.kind === "fatal") {
        diagnostics.dropped += events.length;
        if (out.status === 401 || out.status === 403) {
          this.pausedUntil = Date.now() + KEY_REJECTED_PAUSE_MS;
          diagnostics.report("key_rejected", "AtomicUnit did not accept the ingestion key. Check ATOMICUNIT_INGESTION_KEY. Your application is unaffected.", events.length);
        } else {
          diagnostics.report("delivery_failed", `AtomicUnit refused a batch (HTTP ${out.status}).`, events.length);
        }
        return;
      }
      if (attempt >= this.o.maxRetries) {
        diagnostics.dropped += events.length;
        diagnostics.report(out.limited ? "rate_limited" : "delivery_failed", `${events.length} event(s) were not delivered: ${out.why}. Your application is unaffected.`, events.length);
        return;
      }
      const backoff = Math.min(out.afterMs ?? 200 * 2 ** attempt, 2_000);
      await new Promise((r) => setTimeout(r, backoff + Math.random() * 100).unref?.());
    }
  }

  /** The request as `post` would make it, from the same body and headers. Only the key is left out. */
  private describe(events: number, body: string): string {
    const headers = Object.entries({ ...this.headers(), authorization: "Bearer <your key, not shown>" }).map(([k, v]) => `${k}: ${v}`);
    return [`[atomicunit] Dry run, nothing was sent. This would be 1 request with ${events} event(s), ${Buffer.byteLength(body)} bytes:`, `POST ${this.o.url}`, ...headers, "", JSON.stringify(JSON.parse(body), null, 2)].join("\n");
  }

  private headers(): Record<string, string> {
    return { "content-type": "application/json", authorization: `Bearer ${this.o.key}`, "user-agent": this.o.userAgent, [POLICY_HEADER]: this.o.policy };
  }

  /** One attempt. Ends in time even if `fetch` doesn't: some versions of Node ignore the signal while a body is read. */
  private async post(body: string): Promise<Outcome> {
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Outcome>((r) => {
      timer = setTimeout(() => {
        r({ kind: "retry", why: "timed out", limited: false });
        stop.abort(new DOMException("timed out", "TimeoutError"));
      }, this.o.timeoutMs);
      timer.unref?.();
    });
    const outcome = await Promise.race([this.request(body, stop.signal), late]);
    clearTimeout(timer);
    return outcome;
  }

  private async request(body: string, signal: AbortSignal): Promise<Outcome> {
    try {
      const res = await this.o.fetch(this.o.url, {
        method: "POST",
        headers: this.headers(),
        body,
        // Not followed, so the key stays with the address it is for. "error" would say that too, but Cloudflare refuses it.
        redirect: "manual",
        signal,
      });
      if (res.ok) return { kind: "ok", body: await readAnswer(res, signal) };
      void res.body?.cancel().catch(() => {});
      if (res.status === 429 || res.status >= 500 || res.status === 408) {
        const after = Number(res.headers.get("retry-after"));
        return { kind: "retry", why: `HTTP ${res.status}`, limited: res.status === 429, ...(after > 0 ? { afterMs: after * 1000 } : {}) };
      }
      return { kind: "fatal", status: res.status };
    } catch (err) {
      return { kind: "retry", why: (err as Error)?.name === "TimeoutError" ? "timed out" : "could not connect", limited: false };
    }
  }
}

/** The answer comes from outside the application: it is read up to a limit, and a bad one only means fewer details. */
async function readAnswer(res: Response, signal: AbortSignal): Promise<IngestResponse | null> {
  try {
    const reader = res.body?.getReader();
    if (!reader) return null;
    signal.addEventListener("abort", () => void reader.cancel().catch(() => {}), { once: true });
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ANSWER_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as IngestResponse | null;
  } catch {
    return null;
  }
}

/** Text from the service, made safe for one line of the application's log. */
const plain = (text: unknown): string => String(text).slice(0, 200).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ");
