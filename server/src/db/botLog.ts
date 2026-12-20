import { z } from "zod";
import type { Db } from "./database.js";

export const BotIdSchema = z.enum(["loader", "frames", "editor", "rvs", "seo", "scheduler", "manager", "posting", "system"]);
export type BotId = z.infer<typeof BotIdSchema>;

export const LogLevelSchema = z.enum(["info", "warn", "error"]);
export type LogLevel = z.infer<typeof LogLevelSchema>;

export interface LogEntry {
  readonly id: number;
  readonly at: string;
  readonly bot: BotId;
  readonly level: LogLevel;
  readonly message: string;
  readonly videoId: string | null;
}

const RowSchema = z.object({
  id: z.number().int(),
  at: z.string(),
  bot: BotIdSchema,
  level: LogLevelSchema,
  message: z.string(),
  video_id: z.string().nullable(),
});

const MAX_MESSAGE = 2000;

export function appendLog(
  db: Db,
  entry: { bot: BotId; level: LogLevel; message: string; videoId?: string | null },
  now: Date = new Date(),
): void {
  const message = entry.message.trim().slice(0, MAX_MESSAGE);
  if (message.length === 0) return;
  db.prepare("INSERT INTO bot_log (at, bot, level, message, video_id) VALUES (?, ?, ?, ?, ?)").run(
    now.toISOString(),
    entry.bot,
    entry.level,
    message,
    entry.videoId ?? null,
  );
}

/** Newest first. `limit` is clamped to 1..500. */
export function recentLogs(db: Db, limit: number): LogEntry[] {
  const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)));
  const rows = db
    .prepare("SELECT id, at, bot, level, message, video_id FROM bot_log ORDER BY id DESC LIMIT ?")
    .all(safeLimit);
  return z
    .array(RowSchema)
    .parse(rows)
    .map((r) => ({ id: r.id, at: r.at, bot: r.bot, level: r.level, message: r.message, videoId: r.video_id }));
}
