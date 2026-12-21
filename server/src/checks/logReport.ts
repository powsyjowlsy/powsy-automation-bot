import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";
import type { StatusReport } from "./startup.js";

/** Writes one bot-log line per problem, then a summary line, for every check run. */
export function logStatusReport(db: Db, report: StatusReport): void {
  for (const c of report.checks) {
    if (c.status !== "ok") {
      appendLog(db, { bot: "system", level: c.status === "fail" ? "error" : "warn", message: `${c.label}: ${c.detail}` });
    }
  }
  appendLog(db, {
    bot: "system",
    level: report.ready ? "info" : "warn",
    message: report.ready
      ? "System check passed. Claude jobs can run."
      : "System check found problems. Claude jobs stay off until they are fixed.",
  });
}
