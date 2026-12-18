import { createAtomicUnit, type AtomicUnit, type AtomicUnitOptions, type Diagnostic, type ReportingPolicy } from "../src/index.js";
import type { AtomicUnitEvent, NameEvent, RecordedEvent, UsageEvent } from "../src/schema.js";

/** Everything allowed, as before policies existed. */
export const ALL_NAMED: ReportingPolicy = { revision: 1, customer: "named", user: "named", feature: "named", agent: "named", activity: "named" };
export const TEST_KEY = "atomicunit_test_0123456789abcdefghijklmnop";

export interface Harness {
  sdk: AtomicUnit;
  events: RecordedEvent[];
  names: NameEvent[];
  usage(): UsageEvent[];
  problems: Diagnostic[];
  requests: { url: string; headers: Headers; body: string }[];
}

/** An SDK whose deliveries land in memory. */
export function harness(options: AtomicUnitOptions = {}, respond?: (n: number) => Response | Promise<Response>): Harness {
  const events: RecordedEvent[] = [];
  const names: NameEvent[] = [];
  const problems: Diagnostic[] = [];
  const requests: Harness["requests"] = [];
  const sdk = createAtomicUnit({
    ingestionKey: TEST_KEY,
    endpoint: "https://ingest.test",
    policy: ALL_NAMED,
    silent: true,
    onDiagnostic: (d) => problems.push(d),
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
      const res = respond ? await respond(requests.length) : Response.json({ results: [] });
      if (res.ok) for (const e of (JSON.parse(String(init.body)) as { events: AtomicUnitEvent[] }).events) e.event_type === "name" ? names.push(e) : events.push(e);
      return res;
    }) as typeof fetch,
    ...options,
  });
  return { sdk, events, names, problems, requests, usage: () => events.filter((e): e is UsageEvent => e.event_type === "usage") };
}

export function sse(events: { event?: string; data: unknown }[], opts: { cutAfter?: number } = {}): Response {
  const list = opts.cutAfter === undefined ? events : events.slice(0, opts.cutAfter);
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      const e = list[i++];
      if (!e) {
        if (opts.cutAfter !== undefined) c.error(new TypeError("terminated"));
        else c.close();
        return;
      }
      await new Promise((r) => setTimeout(r, 1));
      const data = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
      c.enqueue(enc.encode(`${e.event ? `event: ${e.event}\n` : ""}data: ${data}\n\n`));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

export const metrics = (e: UsageEvent | undefined) => Object.fromEntries((e?.usage ?? []).map((u) => [u.metric, u.quantity]));
