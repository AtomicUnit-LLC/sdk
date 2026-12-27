import type { Attribution } from "../context.js";
import type { PricingConditions, UsageQuantity, UsageStatus } from "../schema.js";

/** What an adapter learned about one billable operation. Contains counts and ids only, never content. */
export interface ObservedUsage {
  provider: string;
  modelId: string;
  operation: string;
  usage: UsageQuantity[];
  status: UsageStatus;
  reason?: string;
  conditions: PricingConditions;
  /** Only for what several processes can see. Made from the provider's own id, never from the application's. */
  eventId?: string;
}

export interface AdapterHost {
  /** Attribution at the moment of the call; streams may be read elsewhere. */
  context(): Attribution;
  emit(usage: ObservedUsage, context: Attribution, occurredAt: Date): void;
  /** For a service that says what a call cost, in US dollars. */
  cost(charge: { provider: string; modelId: string; amount: number }, context: Attribution, occurredAt: Date): void;
  /** Another AtomicUnit client already records this one's costs. */
  alreadyWrapped(): void;
  /** The provider's client answered in a way that can't be followed, so the call isn't recorded. */
  notFollowed(method: string): void;
}

export interface WrapOptions {
  /**
   * List prices only apply to the provider's own API. Set "first_party" if you reach it through a pass-through
   * address that is billed at list price. Default: decided from the client's base URL.
   */
  platform?: "first_party" | "other";
}
