import { describe, expect, it } from "vitest";
import { ConnectionsReportSchema, HoldSchema, QuotaRowSchema, type Connection } from "../src/index.js";

const AT = "2026-12-24T05:00:00.000Z";
const claude: Connection = {
  engine: "claude-cli",
  state: "connected",
  detail: "Signed in with a Claude plan.",
  fix: null,
  signInEndsAt: AT,
  quota: [{ name: "Session", window: "5 hours", remaining: 0.4, resetsAt: null }],
};
const gemini: Connection = { ...claude, engine: "antigravity-cli", state: "not-signed-in", signInEndsAt: null, quota: null };
const report = { connections: [claude, gemini], hold: null, appVersion: "0.1.0" };

describe("connections report", () => {
  it("accepts one entry per account, with or without a hold", () => {
    expect(ConnectionsReportSchema.parse(report)).toEqual(report);
    expect(ConnectionsReportSchema.safeParse({ ...report, hold: { reason: "disconnect", engine: "claude-cli", at: AT } }).success).toBe(true);
  });

  it("refuses a missing account, an unknown state and an unknown engine", () => {
    expect(ConnectionsReportSchema.safeParse({ ...report, connections: [claude] }).success).toBe(false);
    expect(ConnectionsReportSchema.safeParse({ ...report, connections: [claude, { ...gemini, state: "maybe" }] }).success).toBe(false);
    expect(ConnectionsReportSchema.safeParse({ ...report, connections: [claude, { ...gemini, engine: "openai" }] }).success).toBe(false);
  });

  it("has no room for account details", () => {
    expect(ConnectionsReportSchema.safeParse({ ...report, connections: [{ ...claude, email: "someone@example.com" }, gemini] }).success).toBe(false);
    expect(HoldSchema.safeParse({ reason: "sign-in-lost", engine: "claude-cli", at: AT, email: "someone@example.com" }).success).toBe(false);
  });

  it("keeps what is left of a quota between 0 and 1", () => {
    const row = { name: "Week", window: "7 days", remaining: 1, resetsAt: AT };
    expect(QuotaRowSchema.safeParse(row).success).toBe(true);
    for (const remaining of [-0.1, 1.1]) expect(QuotaRowSchema.safeParse({ ...row, remaining }).success).toBe(false);
  });
});
