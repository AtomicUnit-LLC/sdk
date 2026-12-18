import type { AttributionContext } from "./context.js";
import type { Modes } from "./policy.js";
import { ID_PATTERN, NAME_PATTERN, type Dimensions, type NameEvent } from "./schema.js";

type Kind = NameEvent["kind"];
interface Entry {
  name: string;
  sentAt: number;
}
const MAX = 5_000;
/** Sent again now and then, in case a delivery was lost. */
const REPEAT_MS = 6 * 3_600_000;

function clean(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return NAME_PATTERN.test(name) ? name : undefined;
}

/**
 * Names the application has mentioned, waiting until something is recorded for that customer or user. Someone who causes
 * no activity is never named to AtomicUnit, and a name isn't repeated with every cost. Features and agents that are fixed in
 * code are named once, when the client is created.
 */
export class Names {
  private readonly known = new Map<string, Entry>();
  /** Apart from `known`, so many customers can't push them out. */
  private readonly fixed = new Map<string, Entry>();

  constructor(private readonly modes: Modes, private readonly onInvalid: (field: string) => void, featureNames?: Record<string, string>, agentNames?: Record<string, string>) {
    this.fix("feature", featureNames, "featureNames");
    this.fix("agent", agentNames, "agentNames");
  }

  /** Only named dimensions ever have their names held, let alone sent. */
  private allows(kind: Kind): boolean {
    return this.modes[kind === "account" ? "customer" : kind] === "named";
  }

  private fix(kind: Kind, names: Record<string, string> | undefined, field: string): void {
    if (!this.allows(kind) || !names || typeof names !== "object") return;
    for (const [id, value] of Object.entries(names)) {
      const name = clean(value);
      if (name === undefined || !ID_PATTERN.test(id)) this.onInvalid(field);
      else this.fixed.set(`${kind}:${id}`, { name, sentAt: 0 });
    }
  }

  /** `dims` is the attribution after `ctx` was applied, so a name can't be attached to somebody else's id. */
  note(ctx: AttributionContext, dims: Dimensions): void {
    this.remember("account", dims.account_id, ctx.accountName, "accountName");
    this.remember("user", dims.user_id, ctx.userName, "userName");
    this.remember("agent", dims.agent_id, ctx.agentName, "agentName");
  }

  private remember(kind: Kind, id: string | undefined, value: unknown, field: string): void {
    if (!this.allows(kind) || id === undefined || value === undefined || value === null || value === "") return;
    const name = clean(value);
    if (name === undefined) return this.onInvalid(field);
    const key = `${kind}:${id}`;
    const before = this.known.get(key);
    this.known.delete(key);
    this.known.set(key, before?.name === name ? before : { name, sentAt: 0 });
    if (this.known.size > MAX) this.known.delete(this.known.keys().next().value!);
  }

  /** The names to send along with a record for these dimensions. */
  due(dims: Dimensions, now = Date.now()): Pick<NameEvent, "kind" | "subject_id" | "name">[] {
    const out: Pick<NameEvent, "kind" | "subject_id" | "name">[] = [];
    for (const [kind, id] of [["account", dims.account_id], ["user", dims.user_id], ["feature", dims.feature_id], ["agent", dims.agent_id]] as const) {
      const entry = id === undefined ? undefined : (this.known.get(`${kind}:${id}`) ?? this.fixed.get(`${kind}:${id}`));
      if (!entry || now - entry.sentAt < REPEAT_MS) continue;
      entry.sentAt = now;
      out.push({ kind, subject_id: id!, name: entry.name });
    }
    return out;
  }
}
