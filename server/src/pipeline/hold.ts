import { HoldSchema, type EngineId, type Hold } from "@powsy/shared";
import { z } from "zod";
import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";

/*
 * The pause on all work after an account was signed out, or when work could cost extra. While
 * a hold is stored the worker takes no job and no batch starts. It is in the database, so
 * closing the app does not end it: only the user does, by pressing Resume.
 */

const KEY = "hold";
const RowSchema = z.object({ value_json: z.string() });

const ACCOUNT: Readonly<Record<EngineId, string>> = { "claude-cli": "Claude", "antigravity-cli": "Gemini" };

function why({ reason, engine }: Hold): string {
  switch (reason) {
    case "sign-in-lost":
      return `${ACCOUNT[engine]} was signed out`;
    case "disconnect":
      // The sign-out can still fail or never run.
      return `you asked to sign out of ${ACCOUNT[engine]}`;
    case "extra-usage":
      return "usage credits (extra usage) are on in Claude";
  }
}

/** The banner on the page says the same. */
export const holdMessage = (hold: Hold): string => `Work is paused because ${why(hold)}. Your videos are safe.`;

/** What the user has to do before work can go on. */
export const holdRemedy = (hold: Hold): string =>
  hold.reason === "extra-usage" ? "Turn them off in Claude under Settings > Usage, then press Resume." : "Sign in again, then press Resume.";

/** Null when the stored text is not a hold. */
function parseHold(raw: unknown): Hold | null {
  try {
    const parsed = HoldSchema.safeParse(JSON.parse(RowSchema.parse(raw).value_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The hold, or null when work may go on. One that can't be read still counts. It is replaced
 * by one that can, so this is logged once and not at every look.
 */
export function loadHold(db: Db, now: Date): Hold | null {
  const raw = db.prepare("SELECT value_json FROM app_settings WHERE key = ?").get(KEY);
  if (raw === undefined) return null;
  const stored = parseHold(raw);
  if (stored !== null) return stored;
  // Work always needs Claude, so that is the account to ask for.
  const hold = setHold(db, "sign-in-lost", "claude-cli", now);
  appendLog(db, { bot: "system", level: "warn", kind: "warning", message: "Powsy couldn't read why work was paused, so it stays paused until you press Resume." }, now);
  return hold;
}

export function setHold(db: Db, reason: Hold["reason"], engine: EngineId, now: Date): Hold {
  const hold: Hold = { reason, engine, at: now.toISOString() };
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(hold), hold.at);
  return hold;
}

export function clearHold(db: Db): void {
  db.prepare("DELETE FROM app_settings WHERE key = ?").run(KEY);
}

export function sameHold(a: Hold, b: Hold): boolean {
  return a.reason === b.reason && a.engine === b.engine && a.at === b.at;
}
