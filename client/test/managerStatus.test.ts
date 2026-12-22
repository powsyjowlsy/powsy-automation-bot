import { BOT_IDS, type BotId, type BotState } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { managerStatus } from "../src/lib/managerStatus";
import type { LogStatus } from "../src/store/useAppStore";
import { finding, makeBatch } from "./batchFixtures";

function states(over: Partial<Record<BotId, BotState>> = {}): Record<BotId, BotState> {
  return { ...(Object.fromEntries(BOT_IDS.map((id) => [id, "idle"])) as Record<BotId, BotState>), ...over };
}

function audited(...findings: ReturnType<typeof finding>[]): ReturnType<typeof makeBatch> {
  return makeBatch({
    state: "done",
    audit: { batchId: "b1", at: "2026-12-21T10:02:00.000Z", ok: findings.every((f) => f.severity !== "blocking"), findings, cliCallsUsed: 1, cliCallsBudget: 40 },
  });
}

const blocking = finding("blocking", "no caption");
const warning = finding("warning", "long caption");

describe("managerStatus", () => {
  it.each<LogStatus>(["connecting", "reconnecting"])("says updates are paused while %s, ahead of everything else", (logStatus) => {
    expect(managerStatus(states({ seo: "error" }), audited(blocking), logStatus)).toEqual({ level: "warning", text: "Live updates paused" });
  });

  it("names the failed bot, ahead of the audit", () => {
    expect(managerStatus(states({ scheduler: "error" }), audited(blocking), "live")).toEqual({ level: "error", text: "Scheduler failed" });
  });

  it("names the first failed bot in pipeline order and counts the rest", () => {
    expect(managerStatus(states({ posting: "error", seo: "error" }), null, "live").text).toBe("SEO Caption and 1 more failed");
    expect(managerStatus(states({ posting: "error", scheduler: "error", loader: "error" }), null, "live").text).toBe("Loader and 2 more failed");
  });

  it("counts blocking findings ahead of warnings", () => {
    expect(managerStatus(states(), audited(warning, blocking, blocking, blocking), "live")).toEqual({ level: "error", text: "Audit: 3 to fix" });
  });

  it("counts warnings, singular and plural", () => {
    expect(managerStatus(states(), audited(warning), "live")).toEqual({ level: "warning", text: "Audit: 1 warning" });
    expect(managerStatus(states(), audited(warning, warning), "live")).toEqual({ level: "warning", text: "Audit: 2 warnings" });
  });

  it("says all ok with no batch, no audit, or an audit with only notes", () => {
    const ok = { level: "ok", text: "All ok" };
    expect(managerStatus(states(), null, "live")).toEqual(ok);
    expect(managerStatus(states({ seo: "working", manager: "warning" }), makeBatch(), "live")).toEqual(ok);
    expect(managerStatus(states(), audited(finding("info", "fyi")), "live")).toEqual(ok);
  });
});
