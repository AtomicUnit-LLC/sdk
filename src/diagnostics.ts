export type DiagnosticCode =
  | "missing_key"
  | "dry_run"
  | "policy_missing"
  | "policy_invalid"
  | "identity_unresolved"
  | "missing_endpoint"
  | "browser_runtime"
  | "no_background_delivery"
  | "environment_mismatch"
  | "invalid_identifier"
  | "invalid_name"
  | "invalid_event"
  | "adapter_unsupported"
  | "adapter_error"
  | "call_not_followed"
  | "already_wrapped"
  | "flush_timeout"
  | "queue_full"
  | "delivery_failed"
  | "key_rejected"
  | "rate_limited"
  | "event_rejected"
  | "reference_left_out";

/** Never contains the key, prompts, responses or identifier values. */
export interface Diagnostic {
  code: DiagnosticCode;
  message: string;
  count?: number;
}

export interface DiagnosticsSnapshot {
  /** Whether costs are being sent. */
  enabled: boolean;
  /** Costs are printed instead of sent. */
  dryRun: boolean;
  queued: number;
  delivered: number;
  dropped: number;
  rejected: number;
  lastDeliveredAt: string | null;
  lastProblem: Diagnostic | null;
}

/** Problems that mean data is being lost. Printed once each; the rest only reach onDiagnostic. */
const PRINTED = new Set<DiagnosticCode>([
  "missing_key", "dry_run", "policy_missing", "policy_invalid", "identity_unresolved", "missing_endpoint", "browser_runtime", "no_background_delivery", "environment_mismatch",
  "adapter_unsupported", "call_not_followed", "already_wrapped", "flush_timeout", "key_rejected", "event_rejected", "invalid_identifier", "invalid_name", "delivery_failed", "queue_full", "reference_left_out",
]);

export class Diagnostics {
  delivered = 0;
  dropped = 0;
  rejected = 0;
  lastDeliveredAt: string | null = null;
  lastProblem: Diagnostic | null = null;
  private printed = new Set<DiagnosticCode>();

  constructor(private readonly listener?: (d: Diagnostic) => void, private readonly silent = false) {}

  report(code: DiagnosticCode, message: string, count?: number): void {
    const d: Diagnostic = count === undefined ? { code, message } : { code, message, count };
    this.lastProblem = d;
    if (!this.silent && PRINTED.has(code) && !this.printed.has(code)) {
      this.printed.add(code);
      console.warn(`[atomicunit] ${message}`);
    }
    try {
      const r = this.listener?.(d) as unknown;
      // An async listener that fails must not end the process either.
      if (r instanceof Promise) r.catch(() => {});
    } catch {
      // A listener must not be able to break the application.
    }
  }
}
