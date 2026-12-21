import type { EngineReport } from "@powsy/shared";
import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";

/** Writes one bot-log line per problem, then a summary line, for every engine check. */
export function logEngineReport(db: Db, report: EngineReport): void {
  for (const c of report.checks) {
    if (c.status === "ok") continue;
    const level = c.status === "fail" && c.required ? "error" : "warn";
    appendLog(db, { bot: "system", level, message: `${c.label}: ${c.detail}` });
  }
  appendLog(db, {
    bot: "system",
    level: report.ready ? "info" : "warn",
    message: report.ready
      ? "Engine check passed. Bots can run."
      : "Engine check found problems. Bots stay off until they are fixed.",
  });
}
