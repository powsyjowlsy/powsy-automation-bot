import { randomUUID } from "node:crypto";
import { PlatformSchema, VisibilitySchema, type Platform, type Visibility } from "@powsy/shared";
import { z } from "zod";
import type { Db } from "../db/database.js";

const PostRowSchema = z.object({
  id: z.string(),
  video_id: z.string(),
  platform: PlatformSchema,
  scheduled_at_utc: z.string().nullable(),
  status: z.enum(["planned", "ready", "handed", "posted", "failed"]),
  timezone: z.string().nullable(),
  local_label: z.string().nullable(),
  visibility: VisibilitySchema.nullable(),
  batch_id: z.string().nullable(),
});

export interface StoredPost {
  readonly id: string;
  readonly videoId: string;
  readonly platform: Platform;
  readonly scheduledAtUtc: Date | null;
  readonly status: z.infer<typeof PostRowSchema>["status"];
  readonly timezone: string | null;
  readonly localLabel: string | null;
  readonly visibility: Visibility | null;
  readonly batchId: string | null;
}

const COLUMNS = "id, video_id, platform, scheduled_at_utc, status, timezone, local_label, visibility, batch_id";

function toPost(raw: unknown): StoredPost {
  const r = PostRowSchema.parse(raw);
  return {
    id: r.id,
    videoId: r.video_id,
    platform: r.platform,
    scheduledAtUtc: r.scheduled_at_utc === null ? null : new Date(r.scheduled_at_utc),
    status: r.status,
    timezone: r.timezone,
    localLabel: r.local_label,
    visibility: r.visibility,
    batchId: r.batch_id,
  };
}

export interface PlannedPost {
  readonly videoId: string;
  readonly platform: Platform;
  readonly scheduledAtUtc: Date | null;
  readonly timezone: string;
  readonly localLabel: string | null;
  readonly visibility: Visibility;
  readonly batchId: string;
}

/**
 * Plans (or re-plans) one post. A post already handed to Claude or posted is left
 * alone, so re-running a batch can't move something that is already out.
 */
export function upsertPlannedPost(db: Db, p: PlannedPost, now: Date): void {
  const at = now.toISOString();
  db.prepare(
    `INSERT INTO posts (id, video_id, platform, scheduled_at_utc, status, timezone, local_label, visibility, batch_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'planned', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(video_id, platform) DO UPDATE SET
       scheduled_at_utc = excluded.scheduled_at_utc, status = 'planned', timezone = excluded.timezone,
       local_label = excluded.local_label, visibility = excluded.visibility, batch_id = excluded.batch_id,
       updated_at = excluded.updated_at
     WHERE posts.status NOT IN ('handed', 'posted')`,
  ).run(randomUUID(), p.videoId, p.platform, p.scheduledAtUtc?.toISOString() ?? null, p.timezone, p.localLabel, p.visibility, p.batchId, at, at);
}

/** Posts that already hold a time slot, other than those of `exceptVideoIds`. */
export function occupiedSlots(db: Db, exceptVideoIds: ReadonlySet<string>): StoredPost[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM posts WHERE scheduled_at_utc IS NOT NULL AND status IN ('planned','ready','handed')`)
    .all()
    .map(toPost)
    .filter((p) => !exceptVideoIds.has(p.videoId));
}

export function postsForVideos(db: Db, videoIds: readonly string[]): StoredPost[] {
  if (videoIds.length === 0) return [];
  const marks = videoIds.map(() => "?").join(",");
  return db.prepare(`SELECT ${COLUMNS} FROM posts WHERE video_id IN (${marks}) ORDER BY scheduled_at_utc, platform`).all(...videoIds).map(toPost);
}

/** Marks the batch's planned posts as handed to Claude. Returns how many changed. */
export function markHanded(db: Db, batchId: string, now: Date): number {
  const at = now.toISOString();
  const res = db
    .prepare("UPDATE posts SET status = 'handed', handed_at = ?, updated_at = ? WHERE batch_id = ? AND status = 'planned' AND scheduled_at_utc IS NOT NULL")
    .run(at, at, batchId);
  return Number(res.changes);
}
