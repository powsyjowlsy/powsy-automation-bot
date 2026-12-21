import { EventEmitter } from "node:events";
import {
  EventKindSchema,
  LogLevelSchema,
  LogSourceSchema,
  type EventKind,
  type LogLevel,
  type LogSource,
  type PipelineEvent,
} from "@powsy/shared";
import { z } from "zod";
import type { Db } from "./database.js";

export interface LogEntry {
  readonly id: number;
  readonly at: string;
  readonly bot: LogSource;
  readonly level: LogLevel;
  readonly message: string;
  readonly videoId: string | null;
}

/** The kinds the bot_log table can hold. A note is stored as no kind. */
export type StoredKind = Exclude<EventKind, "note">;

const RowSchema = z.object({
  id: z.number().int(),
  at: z.string(),
  bot: LogSourceSchema,
  level: LogLevelSchema,
  message: z.string(),
  video_id: z.string().nullable(),
  kind: EventKindSchema.exclude(["note"]).nullable(),
});

const MAX_MESSAGE = 2000;

/**
 * Fires "appended" after every log line is written, so open SSE streams can send it
 * at once instead of waiting for their next poll. Carries no data: listeners read
 * the database, which stays the only source of truth.
 */
export const logSignal = new EventEmitter();
logSignal.setMaxListeners(100);

export interface AppendInput {
  readonly bot: LogSource;
  readonly level: LogLevel;
  readonly message: string;
  readonly videoId?: string | null;
  readonly kind?: StoredKind | null;
}

/** Writes one log line and returns its id, or null when the message was blank. */
export function appendLog(db: Db, entry: AppendInput, now: Date = new Date()): number | null {
  const message = entry.message.trim().slice(0, MAX_MESSAGE);
  if (message.length === 0) return null;
  const res = db
    .prepare("INSERT INTO bot_log (at, bot, level, message, video_id, kind) VALUES (?, ?, ?, ?, ?, ?)")
    .run(now.toISOString(), entry.bot, entry.level, message, entry.videoId ?? null, entry.kind ?? null);
  logSignal.emit("appended");
  return Number(res.lastInsertRowid);
}

/** Newest first. `limit` is clamped to 1..500. */
export function recentLogs(db: Db, limit: number): LogEntry[] {
  const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)));
  const rows = db
    .prepare("SELECT id, at, bot, level, message, video_id, kind FROM bot_log ORDER BY id DESC LIMIT ?")
    .all(safeLimit);
  return z
    .array(RowSchema)
    .parse(rows)
    .map((r) => ({ id: r.id, at: r.at, bot: r.bot, level: r.level, message: r.message, videoId: r.video_id }));
}

/**
 * A line with no kind gets one from its level. An info line with no kind is a note: settings
 * saves, switches and lines written before the kind column existed say nothing about work.
 */
function kindFor(level: LogLevel, kind: StoredKind | null): EventKind {
  if (kind !== null) return kind;
  return level === "error" ? "failed" : level === "warn" ? "warning" : "note";
}

/** Events after `afterId`, oldest first, at most `limit` (1..500). Used to resume an SSE stream. */
export function eventsAfter(db: Db, afterId: number, limit: number): PipelineEvent[] {
  const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)));
  const rows = db
    .prepare("SELECT id, at, bot, level, message, video_id, kind FROM bot_log WHERE id > ? ORDER BY id ASC LIMIT ?")
    .all(Math.max(0, Math.trunc(afterId)), safeLimit);
  return z
    .array(RowSchema)
    .parse(rows)
    .map((r) => ({
      id: r.id,
      at: r.at,
      bot: r.bot,
      kind: kindFor(r.level, r.kind),
      level: r.level,
      message: r.message,
      videoId: r.video_id,
    }));
}

/** Id of the newest line, or 0 for an empty log. */
export function latestLogId(db: Db): number {
  const row = z.object({ id: z.number().int().nullable() }).parse(db.prepare("SELECT max(id) AS id FROM bot_log").get());
  return row.id ?? 0;
}
