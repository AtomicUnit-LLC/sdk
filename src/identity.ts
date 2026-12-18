import { createHmac } from "node:crypto";
import { isMadeUp, isPseudonym, keepsReferences, type AttributionState, type Modes, type Tracked } from "./policy.js";

export interface IdentityOptions {
  modes: Modes;
  /** Stays in the application. Never sent, and never the ingestion key. null: one is expected but missing. */
  secret?: string | null;
  /** "customer": two customers can each have a user "1". */
  userIdScope?: "app" | "customer";
}

/**
 * Turns the application's ids into the ids that are sent.
 *
 * With a secret, customer and user ids are replaced by a keyed pseudonym, in named mode too, so switching between named
 * and anonymous keeps one history. Without one, named ids are sent as they are and anonymous ones not at all: whether an
 * id says something can't be told from its shape. A pseudonym depends on the dimension, so the same id used for a
 * customer and a user isn't linked.
 */
export class Identity {
  readonly modes: Modes;

  constructor(private readonly o: IdentityOptions) {
    this.modes = o.modes;
  }

  /** Which execution started which would show agents calling each other, or the activities inside an activity. */
  get keepsHierarchy(): boolean {
    return this.modes.agent !== "disabled" && this.modes.activity !== "disabled";
  }

  resolve(dimension: Tracked, raw: string, customer: string | undefined): { id: string } | { state: AttributionState } {
    const isPerson = dimension === "customer" || dimension === "user";
    const anonymous = this.modes[dimension] === "anonymous";
    const perCustomer = dimension === "user" && this.o.userIdScope === "customer";
    if (perCustomer && customer === undefined) return { state: "no_customer" };
    const scope = perCustomer ? customer! : "";
    if (this.o.secret && (isPerson || anonymous)) return { id: this.pseudonym(dimension, scope, raw, this.o.secret) };
    // Falling back to the application's own id would expose it, and split the history.
    if (anonymous || (isPerson && this.o.secret === null)) return { state: "readable_id" };
    if (!perCustomer) return { id: raw };
    // Without a secret, the customer's id could be found by trying. That is harmless only if it is itself sent.
    return this.modes.customer === "named" ? { id: this.pseudonym(dimension, scope, raw, "atomicunit") } : { state: "readable_id" };
  }

  /** Whether an id from a saved context may be sent: under an anonymous choice only a pseudonym. */
  maySend(dimension: Tracked, id: string): boolean {
    return this.modes[dimension] === "named" || isPseudonym(id);
  }

  /**
   * An event, run or charge id chosen by the application can contain anything, such as part of a customer's id in other
   * letters, or the application's own random id for a person. So it is never searched but always replaced, by a keyed
   * pseudonym: the same value always gives the same result, so repeats are still counted once. Without a secret it can't
   * be replaced safely, and undefined says to leave it out. Sent as it is only if customers and users are, and there is
   * no secret.
   */
  reference(value: string): string | undefined {
    if (this.o.secret) return this.pseudonym("reference", "", value, this.o.secret);
    return keepsReferences(this.modes) ? value : undefined;
  }

  /** An event or run id from a saved context: one this SDK made up is kept, so a job stays linked to its request. */
  carried(value: string): string | undefined {
    return isMadeUp(value) ? value : this.reference(value);
  }

  private pseudonym(domain: string, scope: string, id: string, secret: string): string {
    // Lengths make ("ab", "c") and ("a", "bc") different.
    const hash = createHmac("sha256", secret).update(`atomicunit:v1:${domain}:${scope.length}:${scope}:${id}`).digest("base64url");
    return `p_${hash.slice(0, 22)}`;
  }
}
