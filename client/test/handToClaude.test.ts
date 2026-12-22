import { describe, expect, it } from "vitest";
import { handToClaudeState } from "../src/lib/handToClaude";
import { finding, makeBatch } from "./batchFixtures";

const audit = (ok: boolean) => ({
  batchId: "b1",
  at: "2026-12-21T10:05:00.000Z",
  ok,
  findings: ok ? [] : [finding("blocking", "TikTok caption is missing.")],
  cliCallsUsed: 2,
  cliCallsBudget: 40,
});

describe("handToClaudeState", () => {
  it.each([
    ["no batch", null, "Run a batch first"],
    ["running", makeBatch({ state: "running" }), "Wait for the batch to finish"],
    ["waiting", makeBatch({ state: "waiting" }), "Wait for the batch to finish"],
    ["failed", makeBatch({ state: "failed" }), "The batch failed. See the Bot log."],
    ["done without an audit", makeBatch({ state: "done", audit: null }), "The audit found problems to fix"],
    ["done with a failed audit", makeBatch({ state: "done", audit: audit(false) }), "The audit found problems to fix"],
  ])("is off for %s", (_name, batch, reason) => {
    expect(handToClaudeState(batch)).toEqual({ enabled: false, reason });
  });

  it("is on when the batch is done and the audit passes", () => {
    expect(handToClaudeState(makeBatch({ state: "done", audit: audit(true) }))).toEqual({ enabled: true, reason: null });
  });
});
