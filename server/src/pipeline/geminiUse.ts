import type { EngineId, EngineReport } from "@powsy/shared";
import { z } from "zod";
import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";
import type { Accounts } from "../engines/detect.js";
import { holdMessage, holdRemedy, loadHold, setHold } from "./hold.js";
import { hasOpenJobs } from "./queue.js";

/*
 * Without Gemini, Claude does its work, but it can't hear speech. So a batch that began with
 * Gemini must not go on without it unnoticed: when a check finds Gemini signed out, work is
 * paused, and only Resume starts it again. For that the database remembers whether the work
 * counts on Gemini, also while the app is closed. A batch that began without Gemini, and one
 * that the user let go on without it, don't.
 */

const KEY = "counts-on-gemini";
const RowSchema = z.object({ value_json: z.string() });

/** False when what is stored can't be read. The next check that finds Gemini ready corrects it. */
function countsOnGemini(db: Db): boolean {
  const raw = db.prepare("SELECT value_json FROM app_settings WHERE key = ?").get(KEY);
  if (raw === undefined) return false;
  try {
    return JSON.parse(RowSchema.parse(raw).value_json) === true;
  } catch {
    return false;
  }
}

export function setCountsOnGemini(db: Db, counts: boolean, now: Date): void {
  if (countsOnGemini(db) === counts) return;
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(counts), now.toISOString());
}

/** True when the work counts on Gemini and the last check found it signed out. Not when it couldn't tell. */
export function isGeminiLost(db: Db, accounts: Accounts | null): boolean {
  return accounts?.["antigravity-cli"]?.state === "not-signed-in" && countsOnGemini(db);
}

/** A batch that waits for Continue counts too. */
export function hasUnfinishedWork(db: Db): boolean {
  return hasOpenJobs(db) || db.prepare("SELECT 1 FROM batches WHERE state IN ('running','waiting') LIMIT 1").get() !== undefined;
}

/** Work that is on hold already stays as it is. Returns true when this put it on hold. */
export function pauseIfGeminiLost(db: Db, accounts: Accounts | null, now: Date): boolean {
  if (!isGeminiLost(db, accounts) || !hasUnfinishedWork(db) || loadHold(db, now) !== null) return false;
  const hold = setHold(db, "sign-in-lost", "antigravity-cli", now);
  appendLog(db, { bot: "system", level: "warn", kind: "warning", message: `${holdMessage(hold)} ${holdRemedy(hold)}` }, now);
  return true;
}

/** Runs after every engine check. `changed` is the account that this app just signed in or out itself. */
export function afterEngineCheck(db: Db, report: EngineReport, accounts: Accounts, changed: EngineId | undefined, now: Date): void {
  if (report.engines["antigravity-cli"]) setCountsOnGemini(db, true, now);
  // The user pressed the button, so nothing was lost.
  else if (changed === "antigravity-cli" && accounts["antigravity-cli"]?.state === "not-signed-in") setCountsOnGemini(db, false, now);
  else pauseIfGeminiLost(db, accounts, now);
}
