import { randomUUID } from "node:crypto";
import { instrumentAnthropic } from "./adapters/anthropic.js";
import { instrumentOpenAI } from "./adapters/openai.js";
import { instrumentService, type ServiceName } from "./adapters/services.js";
import { instrumentAISDK } from "./adapters/ai-sdk.js";
import { instrumentClaudeAgent } from "./adapters/claude-agent.js";
import { instrumentLangChain, type LangChainOptions } from "./adapters/langchain.js";
import { isEager, watch } from "./adapters/observe.js";
import type { AdapterHost, WrapOptions } from "./adapters/types.js";
import { adopt, assign, cleanId, current, derive, deserialize, serialize, storage, type ActivityOptions, type Attribution, type AttributionContext, type SerializedContext } from "./context.js";
import { cloudflareBackground, onCloudflare } from "./cloudflare.js";
import { Diagnostics, type Diagnostic, type DiagnosticsSnapshot } from "./diagnostics.js";
import {
  CURRENCY_PATTERN, DECIMAL_PATTERN, ID_PATTERN, MAX_METRICS_PER_EVENT, METRIC_PATTERN, MODEL_PATTERN, PROVIDER_PATTERN, SCHEMA_VERSION,
  type Dimensions, type Environment, type RecordedEvent, type UsageQuantity, type UsageStatus,
} from "./schema.js";
import { Identity } from "./identity.js";
import { Names } from "./names.js";
import { encodeModes, PRODUCT_ONLY, readPolicy, type ReportingPolicy } from "./policy.js";
import { Transport } from "./transport.js";
import { DEFAULT_ENDPOINT, SDK_VERSION } from "./version.js";

export interface AtomicUnitOptions {
  /**
   * What may be sent about customers, users, features, agents and activities. Copy it from AtomicUnit. Without a valid
   * one, only costs for the whole application are recorded.
   */
  policy?: ReportingPolicy;
  /**
   * Default: process.env.ATOMICUNIT_ID_SECRET. Needed for anything the policy calls anonymous, and stays in your app: ids
   * are replaced using it before they are sent. At least 32 characters, and never changed. Without it, anonymous ids are
   * left out. With it, customer and user ids are replaced in named mode too.
   */
  idSecret?: string | undefined;
  /** @deprecated Has no effect. Anonymous ids need `idSecret`, also if they are random. */
  opaqueIds?: boolean;
  /** "customer" if user ids are only unique within a customer. Default "app". */
  userIdScope?: "app" | "customer";
  /** Default: process.env.ATOMICUNIT_INGESTION_KEY. Without one, the SDK does nothing and your app runs as before. */
  ingestionKey?: string;
  /** Default: taken from the key. */
  environment?: Environment;
  /** Default: process.env.ATOMICUNIT_ENDPOINT, then the hosted service. */
  endpoint?: string;
  /** Set false, or ATOMICUNIT_DISABLED=1, to switch telemetry off. */
  enabled?: boolean;
  /**
   * Set true, or ATOMICUNIT_DRY_RUN=1, to see exactly what would be sent: each request is printed and nothing leaves
   * the process. Needs no key. No costs are recorded while it is on.
   */
  dryRun?: boolean;
  /**
   * Runs delivery after the response is sent. Required on serverless hosts, which freeze the process once a
   * response ends. In Next.js pass `after` from "next/server".
   */
  background?: (task: () => Promise<void>) => void;
  /** Deploy or version id, added to every event. Optional. */
  releaseId?: string;
  /** What to call each feature: `{ weekly_brief: "Weekly brief" }`. */
  featureNames?: Record<string, string>;
  /** What to call each agent that is fixed in code: `{ research: "Research agent" }`. */
  agentNames?: Record<string, string>;
  onDiagnostic?: (d: Diagnostic) => void;
  /** Don't print problems to the console. */
  silent?: boolean;
  maxQueueSize?: number;
  flushIntervalMs?: number;
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

/** Attribution given on a single record; anything omitted comes from the surrounding context. */
interface RecordBase extends AttributionContext {
  /** Set this to make your own retries safe: the same id is only counted once. */
  eventId?: string;
  occurredAt?: Date | string;
}
export interface RecordUsageInput extends RecordBase {
  provider: string;
  /** The exact model id or SKU, e.g. "search-advanced". */
  modelId: string;
  usage: UsageQuantity[];
  status?: UsageStatus;
}
export interface RecordCostInput extends RecordBase {
  provider: string;
  modelId?: string;
  /** Decimal string, e.g. "0.04". Numbers are accepted but strings avoid rounding surprises. */
  amount: string | number;
  currency: string;
  /** Unique id of this charge. */
  sourceId: string;
}
export interface RecordDriverInput extends RecordBase {
  metric: string;
  quantity: number | string;
}
export interface RecordActivityInput extends RecordBase {
  activityId: string;
  outcome: "completed" | "failed";
  executionId?: string;
}
export interface RecordRevenueInput extends RecordBase {
  kind: "payment" | "refund" | "fee";
  /** Always positive; `kind` gives the direction. In the currency's main unit: "49.00", not cents. */
  amount: string | number;
  currency: string;
  /** Stable id from the payment provider, so a repeated webhook is counted once. */
  sourceId: string;
}

/** Passed to the function given to withActivity. */
export interface ActivityRun {
  /** Waits for `work` before recording the outcome: for a stream that is read after the function returns. */
  until(work: PromiseLike<unknown>): void;
}

export interface AtomicUnit {
  /** Starts recording usage from an official @anthropic-ai/sdk client. Returns the same client. */
  wrapAnthropic<T extends object>(client: T, options?: WrapOptions): T;
  /** Starts recording usage from an official openai client. Returns the same client. */
  wrapOpenAI<T extends object>(client: T, options?: WrapOptions): T;
  /**
   * Starts recording usage from another service's official client: `wrap("google", new GoogleGenAI({ apiKey }))`. Returns
   * the same client. Which services, and what is measured for each, is in the guide.
   */
  wrap<T extends object>(service: ServiceName, client: T): T;
  /**
   * For the Vercel AI SDK: give it a provider, such as `openai` from `@ai-sdk/openai`, and use what it returns instead.
   * A single model works too. Records every request made with its models.
   */
  wrapAISDK<T extends object>(providerOrModel: T, options?: WrapOptions): T;
  /**
   * For the Claude Agent SDK: give it `query`, or `startup`, from `@anthropic-ai/claude-agent-sdk`, and use what it
   * returns instead. Records what each turn used, by model, subagents included.
   */
  wrapClaudeAgent<T extends object>(queryOrStartup: T, options?: WrapOptions): T;
  /**
   * For LangChain: a chat model or embeddings of `@langchain/openai` or `@langchain/anthropic`. Returns the same model,
   * and measures the ones `bindTools()` and agents make from it.
   */
  wrapLangChain<T extends object>(model: T, options?: LangChainOptions): T;
  /** Sets who the work inside `fn` is for. Use at authenticated request and job boundaries. Creates no activity. */
  withContext<T>(context: AttributionContext, fn: () => T): T;
  /**
   * Runs `fn` as one execution of an activity: every cost inside belongs to it, and its outcome is recorded once.
   * Nested activities get their own execution, linked to the outer one; each cost belongs to the innermost.
   */
  withActivity<T>(activity: ActivityOptions, fn: (run: ActivityRun) => T): T;
  /** The current attribution, after the policy, to put in a queue payload. */
  serializeContext(): SerializedContext;
  /** Restores attribution in a worker. Costs join the execution that queued the work. */
  runWithContext<T>(context: SerializedContext | string | null | undefined, fn: () => T): T;
  recordUsage(input: RecordUsageInput): void;
  recordCost(input: RecordCostInput): void;
  recordDriver(input: RecordDriverInput): void;
  /** For work that can't be wrapped in withActivity. Don't use both for the same execution. */
  recordActivity(input: RecordActivityInput): void;
  recordRevenue(input: RecordRevenueInput): void;
  /**
   * Sends everything queued. Await it at the end of scripts and jobs. Never rejects, and never takes longer than
   * `timeoutMs`, 5 seconds unless you say otherwise.
   */
  flush(options?: { timeoutMs?: number }): Promise<void>;
  diagnostics(): DiagnosticsSnapshot;
}

const KEY_PATTERN = /^atomicunit_(live|test)_[A-Za-z0-9_-]{20,}$/;

export function decimal(value: string | number): string | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return undefined;
    // toString can give 1e-7; toFixed doesn't.
    value = value.toFixed(12).replace(/\.?0+$/, "");
  }
  return typeof value === "string" && DECIMAL_PATTERN.test(value) ? value : undefined;
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return !!v && typeof (v as PromiseLike<unknown>).then === "function";
}

export function createAtomicUnit(given: AtomicUnitOptions = {}): AtomicUnit {
  const options = given ?? {};
  const env = typeof process === "undefined" ? {} : process.env;
  const diagnostics = new Diagnostics(options.onDiagnostic, options.silent);
  const setting = (name: string): string | undefined => env[`ATOMICUNIT_${name}`]?.trim() || undefined;
  const key = options.ingestionKey?.trim() ?? setting("INGESTION_KEY");
  const endpoint = options.endpoint ?? setting("ENDPOINT") ?? DEFAULT_ENDPOINT;
  const kind = KEY_PATTERN.exec(key ?? "")?.[1];
  const keyEnvironment: Environment | undefined = kind === "live" ? "production" : kind === "test" ? "test" : undefined;
  const environment = options.environment ?? keyEnvironment ?? "test";
  const releaseId = cleanId(options.releaseId);

  const policy = readPolicy(options.policy);
  const modes = policy ?? PRODUCT_ONLY;
  // Passed but empty: one was meant to be there. An empty variable alone is the same as none.
  const secret = "idSecret" in options ? (options.idSecret?.trim() ?? "") : env.ATOMICUNIT_ID_SECRET?.trim() || undefined;
  const identity = new Identity({
    modes,
    ...(secret === undefined ? {} : { secret: secret.length >= 32 ? secret : null }),
    ...(options.userIdScope === "customer" ? { userIdScope: "customer" } : {}),
  });

  let transport: Transport | undefined;
  const on = (value: string | undefined) => /^(1|true|yes)$/i.test(value?.trim() ?? "");
  const off = options.enabled === false || on(env.ATOMICUNIT_DISABLED);
  // Either one is enough: in doubt, nothing is sent.
  const dryRun = options.dryRun === true || on(env.ATOMICUNIT_DRY_RUN);
  if (off) {
    // Switched off on purpose: say nothing.
  } else if ("window" in globalThis && "document" in globalThis) {
    diagnostics.report("browser_runtime", "The AtomicUnit SDK is server-only and is switched off in the browser. The ingestion key must never reach a browser.");
  } else if (!dryRun && !key) {
    diagnostics.report("missing_key", "ATOMICUNIT_INGESTION_KEY is not set, so no costs are being recorded. Your application is unaffected.");
  } else if (!dryRun && !KEY_PATTERN.test(key!)) {
    diagnostics.report("key_rejected", "ATOMICUNIT_INGESTION_KEY doesn't look like an AtomicUnit key, so no costs are being recorded.");
  } else if (!dryRun && !isSafeEndpoint(endpoint)) {
    diagnostics.report("missing_endpoint", "ATOMICUNIT_ENDPOINT must be an https:// address, so no costs are being recorded.");
  } else {
    if (options.environment && keyEnvironment && options.environment !== keyEnvironment) {
      diagnostics.report("environment_mismatch", `The ingestion key is for "${keyEnvironment}" but environment is set to "${options.environment}". AtomicUnit will refuse these events.`);
    }
    const perRequest = onCloudflare();
    const background = options.background ?? (perRequest ? cloudflareBackground() : undefined);
    if (perRequest && !background) {
      diagnostics.report("no_background_delivery", "Cloudflare stops work once a request is answered. Set the nodejs_compat flag and a compatibility date from April 2025 on, or await atomicunit.flush() in each request.");
    }
    if (!options.background && (env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME)) {
      diagnostics.report("no_background_delivery", "This host can freeze before costs are sent. Pass `background` to createAtomicUnit (in Next.js: `after` from \"next/server\"), or await atomicunit.flush().");
    }
    if (dryRun) diagnostics.report("dry_run", "Dry run: what would be sent is printed here, and no costs are being recorded. Remove ATOMICUNIT_DRY_RUN or dryRun to start.");
    transport = new Transport({
      url: `${endpoint.replace(/\/+$/, "")}/api/v1/events`,
      key: key ?? "",
      ...(dryRun ? { show: (request: string) => console.warn(request) } : {}),
      fetch: options.fetch ?? ((...args) => globalThis.fetch(...args)),
      diagnostics,
      ...(background ? { background } : {}),
      ...(perRequest ? { perRequest } : {}),
      maxQueue: options.maxQueueSize ?? 2_000,
      flushIntervalMs: options.flushIntervalMs ?? 1_000,
      timeoutMs: options.timeoutMs ?? 5_000,
      maxRetries: 2,
      userAgent: `atomicunit-sdk-node/${SDK_VERSION}`,
      policy: `${policy?.revision ?? 0} ${encodeModes(modes)}`,
    });
    if (options.policy === undefined) diagnostics.report("policy_missing", "No reporting policy is set, so only costs for the whole application are recorded. Copy `policy` from the Setup page into createAtomicUnit.");
    else if (!policy) diagnostics.report("policy_invalid", "The reporting policy isn't complete, so only costs for the whole application are recorded. Copy `policy` from the Setup page again.");
  }

  const invalid = (what: string) => diagnostics.report("invalid_identifier", `Ignored an invalid ${what}. Use opaque ids: letters, digits and _ . : | - only, never emails or names.`);

  const names = new Names(modes, (field) => diagnostics.report("invalid_name", `Ignored an invalid ${field}. Use up to 120 characters and never an email address.`),
    transport && options.featureNames, transport && options.agentNames);

  /** Marks the context this client made. Context from another client goes through this one's policy again. */
  const self = {};
  const adopted = new WeakMap<Attribution, Attribution>();
  function mine(): Attribution {
    const a = current();
    if (a.owner === undefined || a.owner === self) return a;
    let out = adopted.get(a);
    if (!out) {
      out = adopt(a, identity);
      out.owner = self;
      adopted.set(a, out);
    }
    return out;
  }

  /** Applies `ctx` and takes note of any names in it. */
  function enter(parent: Attribution, ctx: AttributionContext): Attribution {
    const next = derive(parent, ctx, identity, invalid);
    next.owner = self;
    if (!transport) return next;
    if (Object.values(next.states).includes("readable_id")) {
      diagnostics.report("identity_unresolved", "An id that must be anonymous was left out, because ATOMICUNIT_ID_SECRET isn't set or is shorter than 32 characters. See \"Anonymous ids\" in the guide.");
    }
    names.note(ctx, next.ids);
    return next;
  }

  function sendNames(dims: Dimensions): void {
    if (!transport) return;
    for (const n of names.due(dims)) {
      transport.enqueue({ schema_version: SCHEMA_VERSION, event_id: `name_${randomUUID()}`, occurred_at: new Date().toISOString(), environment, event_type: "name", ...n });
    }
  }

  type Body = RecordedEvent extends infer E ? (E extends RecordedEvent ? Omit<E, "schema_version" | "event_id" | "occurred_at" | "environment" | keyof Dimensions> : never) : never;

  /** An id the application chose, replaced by the policy. Undefined, and reported, if it can't be sent. */
  function reference(name: string, value: string): string | undefined {
    const out = identity.reference(value);
    if (out === undefined) {
      diagnostics.report("reference_left_out", `${name}: this record has its own id, which is only sent replaced, so it was left out. Set ATOMICUNIT_ID_SECRET (32 characters or more), or name both customers and users. See "Anonymous ids" in the guide.`);
    }
    return out;
  }

  /** The only way into the queue. `a` has been through the policy; this keeps ids out of the other fields. `own`: the ids aren't the application's. */
  function send(body: Body, a: Attribution, at: Date, eventId?: string, name = "event", own = false): void {
    if (!transport || (body.event_type === "activity" && modes.activity === "disabled")) return;
    // Sending a record with a made-up id instead could count it twice when the application sends it again.
    const id = eventId === undefined ? `evt_${randomUUID()}` : own ? eventId : reference(name, eventId);
    const source = "source_id" in body ? (own ? body.source_id : reference(name, body.source_id)) : undefined;
    if (id === undefined || ("source_id" in body && source === undefined)) {
      diagnostics.dropped++;
      return;
    }
    transport.enqueue({
      schema_version: SCHEMA_VERSION,
      event_id: id,
      occurred_at: at.toISOString(),
      environment,
      ...(releaseId ? { release_id: releaseId } : {}),
      ...a.ids,
      ...(Object.keys(a.states).length ? { attribution: a.states } : {}),
      ...body,
      ...(source === undefined ? {} : { source_id: source }),
    } as RecordedEvent);
    sendNames(a.ids);
  }

  /** Validates and sends a hand-written record. Bad input is reported and dropped; it never throws. */
  function record(name: string, input: RecordBase, build: () => Body | string, finish: (a: Attribution) => boolean | void = () => {}): void {
    if (!transport) return;
    try {
      const body = build();
      const at = input.occurredAt === undefined ? new Date() : new Date(input.occurredAt);
      if (typeof body === "string") return diagnostics.report("invalid_event", `${name}: ${body}`);
      if (Number.isNaN(at.getTime())) return diagnostics.report("invalid_event", `${name}: occurredAt is not a valid date`);
      if (input.eventId !== undefined && !ID_PATTERN.test(input.eventId)) return diagnostics.report("invalid_event", `${name}: eventId is not a valid id`);
      const a = enter(mine(), input);
      if (finish(a) === false) return;
      send(body, a, at, input.eventId, name);
    } catch {
      diagnostics.report("invalid_event", `${name}: the record could not be read`);
    }
  }

  const host: AdapterHost = {
    context: mine,
    alreadyWrapped: () => diagnostics.report("already_wrapped", "A provider client was already wrapped by another AtomicUnit client, which keeps recording its costs. This one records none for it. Create one AtomicUnit client and use it everywhere."),
    notFollowed: (method) => diagnostics.report("call_not_followed", `A provider call (${method}) could not be followed, so its costs are not recorded. The provider's package may be a version this SDK doesn't know. Your application is unaffected.`),
    emit(o, context, at) {
      try {
        send({
          event_type: "usage",
          provider: o.provider,
          model_id: MODEL_PATTERN.test(o.modelId) ? o.modelId : "unknown",
          operation: o.operation,
          usage: o.usage,
          usage_status: o.status,
          ...(o.reason ? { usage_status_reason: o.reason } : {}),
          conditions: o.conditions,
        }, context, at, o.eventId !== undefined && ID_PATTERN.test(o.eventId) ? o.eventId : undefined, "event", true);
      } catch {
        diagnostics.report("adapter_error", "A provider call could not be recorded.");
      }
    },
    cost(c, context, at) {
      try {
        const amount = decimal(c.amount);
        if (amount === undefined) throw new Error();
        // Each call is seen once, so its id can be random. It isn't the application's, so there is nothing to replace.
        send({ event_type: "cost", provider: c.provider, model_id: MODEL_PATTERN.test(c.modelId) ? c.modelId : "unknown", amount, currency: "USD", source_id: `call_${randomUUID()}` }, context, at, undefined, "event", true);
      } catch {
        diagnostics.report("adapter_error", "A provider call could not be recorded.");
      }
    },
  };

  function instrumented<T extends object>(client: T, name: string, instrument: () => boolean): T {
    if (!transport) return client;
    try {
      if (!instrument()) diagnostics.report("adapter_unsupported", `${name}: this client isn't a supported version of the official SDK, so its costs are not recorded.`);
    } catch {
      diagnostics.report("adapter_unsupported", `${name}: this client could not be instrumented, so its costs are not recorded.`);
    }
    return client;
  }

  return {
    wrapAnthropic: (client, o = {}) => instrumented(client, "wrapAnthropic", () => instrumentAnthropic(client, host, o)),
    wrapOpenAI: (client, o = {}) => instrumented(client, "wrapOpenAI", () => instrumentOpenAI(client, host, o)),
    wrapAISDK(given, o = {}) {
      let wrapped: typeof given | undefined;
      instrumented(given, "wrapAISDK", () => !!(wrapped = instrumentAISDK(given, host, o)));
      return wrapped ?? given;
    },
    wrapClaudeAgent(given, o = {}) {
      let wrapped: typeof given | undefined;
      instrumented(given, "wrapClaudeAgent", () => !!(wrapped = instrumentClaudeAgent(given, host, o)));
      return wrapped ?? given;
    },
    wrapLangChain: (model, o = {}) => instrumented(model, "wrapLangChain", () => instrumentLangChain(model, host, o)),
    wrap: (service, client) => instrumented(client, `wrap(${JSON.stringify(service)})`, () => instrumentService(service, client, host)),

    withContext: (context, fn) => storage.run(enter(mine(), context ?? {}), fn),

    withActivity(activity, fn) {
      // Switched off: the function runs as if AtomicUnit weren't there.
      if (!transport) return fn({ until: () => {} });
      const parent = mine();
      const here = enter(parent, activity ?? {});
      assign(here, "activity", activity?.activityId, identity, invalid, "activityId");
      delete here.ids.parent_execution_id;
      if (parent.ids.execution_id && identity.keepsHierarchy) here.ids.parent_execution_id = parent.ids.execution_id;
      here.ids.execution_id = `run_${randomUUID()}`;
      const named = cleanId(activity?.activityId) !== undefined;
      const end = (outcome: "completed" | "failed") => {
        if (named) send({ event_type: "activity", outcome }, here, new Date());
      };
      const later: PromiseLike<unknown>[] = [];
      const run: ActivityRun = {
        until: (work) => {
          // Only a promise already under way: following a query builder could run it again.
          if (!isEager(work)) return;
          const seen = Promise.resolve(work);
          seen.catch(() => {}); // Observed even if `fn` fails first, so it can't become an unhandled rejection.
          later.push(seen);
        },
      };
      const settle = () => {
        if (!later.length) end("completed");
        else Promise.all(later).then(() => end("completed"), () => end("failed"));
      };
      return storage.run(here, () => {
        let result: ReturnType<typeof fn>;
        try {
          result = fn(run);
        } catch (err) {
          end("failed");
          throw err;
        }
        // The caller gets the same value or the same error, and Node still reports a failure nobody handles. Something
        // that only looks like a promise, such as a query builder that runs each time it is awaited, is given back
        // untouched, and the outcome isn't known: return a promise (an async function) to have it recorded.
        if (isEager(result)) return watch(result, settle, () => end("failed"), settle);
        if (isThenable(result)) return result;
        settle();
        return result;
      });
    },

    serializeContext() {
      const here = mine();
      // The worker that picks this up may know only the ids.
      sendNames(here.ids);
      return serialize(here);
    },
    runWithContext: (context, fn) => storage.run({ ...deserialize(context, identity), owner: self }, fn),

    recordUsage: (i) => record("recordUsage", i, () => {
      if (!PROVIDER_PATTERN.test(i.provider)) return "provider must be a short lowercase name";
      if (!MODEL_PATTERN.test(i.modelId)) return "modelId is not valid";
      if (!Array.isArray(i.usage) || i.usage.length > MAX_METRICS_PER_EVENT) return "usage must be a list of metrics";
      const usage: UsageQuantity[] = [];
      for (const u of i.usage) {
        const quantity = decimal(u.quantity);
        if (!METRIC_PATTERN.test(u.metric) || quantity === undefined) return "each usage entry needs a snake_case metric and a quantity of 0 or more";
        usage.push({ metric: u.metric, quantity });
      }
      if (!usage.length && (i.status ?? "complete") === "complete") return "usage is empty; set status to \"unknown\" if the amount isn't known";
      return { event_type: "usage", provider: i.provider, model_id: i.modelId, usage, usage_status: i.status ?? "complete" };
    }),

    recordCost: (i) => record("recordCost", i, () => {
      const amount = decimal(i.amount);
      if (!PROVIDER_PATTERN.test(i.provider)) return "provider must be a short lowercase name";
      if (i.modelId !== undefined && !MODEL_PATTERN.test(i.modelId)) return "modelId is not valid";
      if (amount === undefined) return "amount must be a decimal of 0 or more";
      if (!CURRENCY_PATTERN.test(i.currency)) return "currency must be a 3-letter code such as USD";
      if (!ID_PATTERN.test(i.sourceId)) return "sourceId is required and must be a stable id";
      return { event_type: "cost", provider: i.provider, ...(i.modelId ? { model_id: i.modelId } : {}), amount, currency: i.currency, source_id: i.sourceId };
    }),

    recordDriver: (i) => record("recordDriver", i, () => {
      const quantity = decimal(i.quantity);
      if (!METRIC_PATTERN.test(i.metric) || quantity === undefined) return "needs a snake_case metric and a quantity of 0 or more";
      return { event_type: "driver", metric: i.metric, quantity };
    }),

    recordActivity(given) {
      const i = given ?? {};
      const activityId = cleanId(i.activityId);
      if (!activityId) return invalid("activityId");
      const ownId = cleanId(i.executionId);
      record("recordActivity", i, () => (i.outcome === "completed" || i.outcome === "failed" ? { event_type: "activity", outcome: i.outcome } : "outcome must be completed or failed"), (a) => {
        assign(a, "activity", activityId, identity, invalid, "activityId");
        const executionId = ownId === undefined ? `run_${randomUUID()}` : reference("recordActivity", ownId);
        if (executionId === undefined) return false;
        a.ids.execution_id = executionId;
      });
    },

    recordRevenue: (i) => record("recordRevenue", i, () => {
      const amount = decimal(i.amount);
      if (!["payment", "refund", "fee"].includes(i.kind)) return "kind must be payment, refund or fee";
      if (amount === undefined) return "amount must be a decimal of 0 or more";
      const currency = typeof i.currency === "string" ? i.currency.toUpperCase() : "";
      if (!CURRENCY_PATTERN.test(currency)) return "currency must be a 3-letter code such as USD";
      if (!ID_PATTERN.test(i.sourceId)) return "sourceId is required and must be a stable id";
      return { event_type: "revenue", kind: i.kind, amount, currency, source_id: i.sourceId };
    }),

    flush: async (o) => transport?.flush(o?.timeoutMs),
    diagnostics: () => ({
      enabled: !!transport && !dryRun,
      dryRun: !!transport && dryRun,
      queued: transport?.queued ?? 0,
      delivered: diagnostics.delivered,
      dropped: diagnostics.dropped,
      rejected: diagnostics.rejected,
      lastDeliveredAt: diagnostics.lastDeliveredAt,
      lastProblem: diagnostics.lastProblem,
    }),
  };
}

/** The key travels with every request, so plain http is only allowed to this machine. */
function isSafeEndpoint(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.username || u.password) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}
