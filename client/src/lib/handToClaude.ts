import type { Batch } from "@powsy/shared";

export interface HandToClaudeState {
  readonly enabled: boolean;
  /** Why the button is off; null when it is on. */
  readonly reason: string | null;
}

const off = (reason: string): HandToClaudeState => ({ enabled: false, reason });

export function handToClaudeState(batch: Batch | null): HandToClaudeState {
  if (batch === null) return off("Run a batch first");
  if (batch.state === "running" || batch.state === "waiting") return off("Wait for the batch to finish");
  if (batch.state === "failed") return off("The batch failed. See the Bot log.");
  if (batch.audit?.ok !== true) return off("The audit found problems to fix");
  return { enabled: true, reason: null };
}
