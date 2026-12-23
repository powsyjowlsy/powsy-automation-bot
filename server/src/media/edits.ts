import { EditPlanSchema, EditResultSchema, EditReviewSchema, EditStateSchema, type EditPlan, type EditResult, type EditReview, type EditState, type ReviewOutcome } from "@powsy/shared";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/database.js";

/*
 * Rows of the edits table: one per run of the Video Editor on a video. Rows and
 * finished clips are never deleted. Attempt numbers go on across batches.
 */

export interface StoredEdit {
  readonly id: string;
  readonly videoId: string;
  readonly batchId: string | null;
  readonly attempt: number;
  readonly state: EditState;
  readonly plan: EditPlan;
  /** The finished clip, or null when there is none. */
  readonly outputPath: string | null;
  readonly result: EditResult | null;
  readonly review: EditReview | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const json = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema);

const EditRowSchema = z.object({
  id: z.string(),
  video_id: z.string(),
  batch_id: z.string().nullable(),
  attempt: z.number().int(),
  status: EditStateSchema,
  plan_json: json(EditPlanSchema),
  output_path: z.string().nullable(),
  result_json: json(EditResultSchema).nullable(),
  review_json: json(EditReviewSchema).nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const COLUMNS = "id, video_id, batch_id, attempt, status, plan_json, output_path, result_json, review_json, error, created_at, updated_at";

function toEdit(raw: unknown): StoredEdit {
  const r = EditRowSchema.parse(raw);
  return {
    id: r.id,
    videoId: r.video_id,
    batchId: r.batch_id,
    attempt: r.attempt,
    state: r.status,
    plan: r.plan_json,
    outputPath: r.output_path,
    result: r.result_json,
    review: r.review_json,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// Every edit the app writes has a plan; a row without one is not an edit it can read.
const SELECT = `SELECT ${COLUMNS} FROM edits WHERE plan_json IS NOT NULL AND video_id = ?`;

/** Adds the video's next attempt. One statement, so two writers can't take the same number. */
export function createEdit(db: Db, edit: { videoId: string; batchId: string; plan: EditPlan; state: Extract<EditState, "rendering" | "reviewing"> }, now: Date): StoredEdit {
  const at = now.toISOString();
  const raw = db
    .prepare(
      `INSERT INTO edits (id, video_id, batch_id, attempt, plan_json, status, created_at, updated_at)
       SELECT ?, ?, ?, coalesce(max(attempt), 0) + 1, ?, ?, ?, ? FROM edits WHERE video_id = ?
       RETURNING ${COLUMNS}`,
    )
    .get(randomUUID(), edit.videoId, edit.batchId, JSON.stringify(EditPlanSchema.parse(edit.plan)), edit.state, at, at, edit.videoId);
  return toEdit(raw);
}

/** The number the video's next edit will get. */
export function nextAttempt(db: Db, videoId: string): number {
  const row = db.prepare("SELECT coalesce(max(attempt), 0) + 1 AS n FROM edits WHERE video_id = ?").get(videoId);
  return z.object({ n: z.number().int() }).parse(row).n;
}

/** The clip is made and waits for its review. */
export function setEditResult(db: Db, id: string, made: { outputPath: string; result: EditResult }, now: Date): void {
  db.prepare("UPDATE edits SET output_path = ?, result_json = ?, status = 'reviewing', error = NULL, updated_at = ? WHERE id = ?").run(
    made.outputPath,
    JSON.stringify(EditResultSchema.parse(made.result)),
    now.toISOString(),
    id,
  );
}

const STATE_AFTER: Readonly<Record<ReviewOutcome, EditState>> = {
  passed: "passed",
  off: "passed",
  failed: "failed",
  unreviewed: "failed",
  revise: "failed",
};

export function setEditReview(db: Db, id: string, review: EditReview, now: Date): void {
  const clean = EditReviewSchema.parse(review);
  db.prepare("UPDATE edits SET review_json = ?, status = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(clean), STATE_AFTER[clean.outcome], now.toISOString(), id);
}

/** A render that made no clip. */
export function failEdit(db: Db, id: string, error: string, now: Date): void {
  db.prepare("UPDATE edits SET status = 'failed', error = ?, updated_at = ? WHERE id = ?").run(error.slice(0, 2000), now.toISOString(), id);
}

const newest = (db: Db, condition: string, videoId: string, batchId: string): StoredEdit | null => {
  const raw = db.prepare(`${SELECT} AND batch_id = ? AND ${condition} ORDER BY attempt DESC LIMIT 1`).get(videoId, batchId);
  return raw === undefined ? null : toEdit(raw);
};

/** This batch's newest edit that has a finished clip. */
export function latestClipEdit(db: Db, videoId: string, batchId: string): StoredEdit | null {
  return newest(db, "output_path IS NOT NULL", videoId, batchId);
}

/** The edit this batch posts: the newest with a clip, or one that keeps the original. Null when there is none. */
export function finalEdit(db: Db, videoId: string, batchId: string): StoredEdit | null {
  return newest(db, "(output_path IS NOT NULL OR json_extract(plan_json, '$.mode') = 'original')", videoId, batchId);
}

/** Newest first, from every batch, at most `limit` (1..100). */
export function editsForVideo(db: Db, videoId: string, limit: number): StoredEdit[] {
  const safe = Math.min(100, Math.max(1, Math.trunc(limit)));
  return db.prepare(`${SELECT} ORDER BY attempt DESC LIMIT ?`).all(videoId, safe).map(toEdit);
}

/** Renders this batch started for the video and never finished. */
export function renderingEdits(db: Db, videoId: string, batchId: string): StoredEdit[] {
  return db.prepare(`${SELECT} AND batch_id = ? AND status = 'rendering' ORDER BY attempt`).all(videoId, batchId).map(toEdit);
}

/** How many times this batch has edited the video again: its clips, not counting the first. */
export function countReEdits(db: Db, videoId: string, batchId: string): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM edits WHERE video_id = ? AND batch_id = ? AND output_path IS NOT NULL AND json_extract(plan_json, '$.mode') = 'edit'")
    .get(videoId, batchId);
  return Math.max(0, z.object({ n: z.number().int() }).parse(row).n - 1);
}
