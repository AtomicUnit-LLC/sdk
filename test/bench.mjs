// Time the SDK adds to the caller's thread per instrumented provider call, against an uninstrumented one.
import Anthropic from "@anthropic-ai/sdk";
import { createAtomicUnit } from "../dist/index.js";
const body = JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "x" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null } });
const make = () => new Anthropic({ apiKey: "x", fetch: async () => new Response(body, { headers: { "content-type": "application/json" } }) });
const atomicunit = createAtomicUnit({ policy: { revision: 1, customer: "anonymous", user: "anonymous", feature: "named", agent: "named", activity: "named" }, idSecret: "s".repeat(40), ingestionKey: "atomicunit_test_0123456789abcdefghijklmnop", endpoint: "https://x.test", maxQueueSize: 1e6, fetch: async () => Response.json({ results: [] }) });
const params = { model: "claude-opus-5-5", max_tokens: 1, messages: [{ role: "user", content: "x" }] };
const plain = make();
const wrapped = atomicunit.wrapAnthropic(make());
const N = 5000;
const time = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t; };
const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)].toFixed(3);
for (let i = 0; i < 500; i++) { await plain.messages.create(params); await wrapped.messages.create(params); }
const a = [], b = [];
for (let i = 0; i < N; i++) {
  a.push(await time(() => plain.messages.create(params)));
  b.push(await time(() => atomicunit.withActivity({ accountId: "a", userId: "u", featureId: "f", activityId: "x" }, () => wrapped.messages.create(params))));
}
await atomicunit.flush();
console.log(JSON.stringify({ calls: N, node: process.version, plain_ms: { p50: q(a, 0.5), p95: q(a, 0.95) }, instrumented_ms: { p50: q(b, 0.5), p95: q(b, 0.95), p99: q(b, 0.99) }, added_p95_ms: (q(b, 0.95) - q(a, 0.95)).toFixed(3) }, null, 2));
