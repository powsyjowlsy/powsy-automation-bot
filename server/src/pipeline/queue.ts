import { BotIdSchema, type BotId } from "@powsy/shared";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/database.js";

/*
 * Job queue on the jobs table from migration 1 (batch_id added in migration 3).
 * States: queued -> running -> done | failed, or running -> parked (waiting for a
 * subscription quota to reset) -> running again once run_after has passed.
 * Claiming is one UPDATE ... RETURNING, so a job can never be taken twice.
 */

export const JobStateSchema = z.enum(["queued", "running", "parked", "done", "failed"]);
export type JobState = z.infer<typeof JobStateSchema>;

const JobRowSchema = z.object({
  id: z.string(),
  bot: BotIdSchema,
  video_id: z.string().nullable(),
  batch_id: z.string().nullable(),
  state: JobStateSchema,
  attempts: z.number().int(),
  run_after: z.string().nullable(),
  last_error: z.string().nullable(),
});

export interface Job {
  readonly id: string;
  readonly bot: BotId;
  readonly videoId: string | null;
  readonly batchId: string | null;
  readonly state: JobState;
  readonly attempts: number;
  readonly runAfter: string | null;
  readonly lastError: string | null;
}

const COLUMNS = "id, bot, video_id, batch_id, state, attempts, run_after, last_error";

function toJob(raw: unknown): Job {
  const r = JobRowSchema.parse(raw);
  return { id: r.id, bot: r.bot, videoId: r.video_id, batchId: r.batch_id, state: r.state, attempts: r.attempts, runAfter: r.run_after, lastError: r.last_error };
}

const clipError = (message: string): string => (message.length > 2000 ? `${message.slice(0, 1997)}...` : message);

export function enqueueJob(db: Db, job: { bot: BotId; videoId: string | null; batchId: string }, now: Date): string {
  const id = randomUUID();
  const at = now.toISOString();
  db.prepare(
    `INSERT INTO jobs (id, bot, video_id, batch_id, state, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)`,
  ).run(id, job.bot, job.videoId, job.batchId, at, at);
  return id;
}

/** Takes the oldest job that is due, marks it running and returns it, or null. */
export function claimNextJob(db: Db, now: Date, leaseMs: number): Job | null {
  const at = now.toISOString();
  const raw = db
    .prepare(
      `UPDATE jobs SET state = 'running', attempts = attempts + 1, lease_until = ?, updated_at = ?
       WHERE id = (
         SELECT id FROM jobs
         WHERE state IN ('queued', 'parked') AND (run_after IS NULL OR run_after <= ?)
         ORDER BY created_at, rowid LIMIT 1
       )
       RETURNING ${COLUMNS}`,
    )
    .get(new Date(now.getTime() + leaseMs).toISOString(), at, at);
  return raw === undefined ? null : toJob(raw);
}

export function completeJob(db: Db, id: string, now: Date): void {
  db.prepare("UPDATE jobs SET state = 'done', lease_until = NULL, last_error = NULL, updated_at = ? WHERE id = ?").run(now.toISOString(), id);
}

export function failJob(db: Db, id: string, error: string, now: Date): void {
  db.prepare("UPDATE jobs SET state = 'failed', lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?").run(clipError(error), now.toISOString(), id);
}

/** Waits for a quota reset. Doesn't count as a failed try. */
export function parkJob(db: Db, id: string, runAfter: Date, error: string, now: Date): void {
  db.prepare("UPDATE jobs SET state = 'parked', attempts = max(attempts - 1, 0), run_after = ?, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?").run(
    runAfter.toISOString(),
    clipError(error),
    now.toISOString(),
    id,
  );
}

/** Puts a job back as if it had not been taken. */
export function requeueJob(db: Db, id: string, error: string, now: Date): void {
  db.prepare("UPDATE jobs SET state = 'queued', attempts = max(attempts - 1, 0), run_after = NULL, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?").run(
    clipError(error),
    now.toISOString(),
    id,
  );
}

/** Tries again later; the attempt still counts. */
export function retryJobLater(db: Db, id: string, runAfter: Date, error: string, now: Date): void {
  db.prepare("UPDATE jobs SET state = 'queued', run_after = ?, lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ?").run(
    runAfter.toISOString(),
    clipError(error),
    now.toISOString(),
    id,
  );
}

/**
 * Jobs left "running" by a crash or a forced quit go back in the queue. Called at
 * startup, when nothing can really be running yet.
 */
export function requeueInterruptedJobs(db: Db, now: Date): number {
  const res = db
    .prepare("UPDATE jobs SET state = 'queued', lease_until = NULL, updated_at = ? WHERE state = 'running'")
    .run(now.toISOString());
  return Number(res.changes);
}

export function jobsForBatch(db: Db, batchId: string): Job[] {
  return db.prepare(`SELECT ${COLUMNS} FROM jobs WHERE batch_id = ? ORDER BY created_at, rowid`).all(batchId).map(toJob);
}

export function getJob(db: Db, id: string): Job | null {
  const raw = db.prepare(`SELECT ${COLUMNS} FROM jobs WHERE id = ?`).get(id);
  return raw === undefined ? null : toJob(raw);
}

/** Ids of videos with a queued, running or parked job in any batch. */
export function videosWithActiveJobs(db: Db): Set<string> {
  const rows = z
    .array(z.object({ video_id: z.string() }))
    .parse(db.prepare("SELECT DISTINCT video_id FROM jobs WHERE video_id IS NOT NULL AND state IN ('queued','running','parked')").all());
  return new Set(rows.map((r) => r.video_id));
}

/** True while a batch still has work to do, also when that work is waiting for quota. */
export function hasOpenJobs(db: Db): boolean {
  return db.prepare("SELECT 1 FROM jobs WHERE state IN ('queued','running','parked') LIMIT 1").get() !== undefined;
}
