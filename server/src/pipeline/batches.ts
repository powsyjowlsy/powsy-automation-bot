import {
  BatchStageSchema,
  BatchStateSchema,
  ManagerAuditReportSchema,
  type Batch,
  type BatchStage,
  type BatchState,
  type ManagerAuditReport,
  type ManagerParams,
} from "@powsy/shared";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { inTransaction, type Db } from "../db/database.js";

const BatchRowSchema = z.object({
  id: z.string(),
  state: BatchStateSchema,
  stage: BatchStageSchema,
  execution_mode: z.enum(["run-all", "step-by-step"]),
  affiliate_mode: z.number().int(),
  cli_calls_budget: z.number().int(),
  cli_calls_used: z.number().int(),
  audit_json: z.string().nullable(),
  note: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

// The old stage column has no room for newer names; batches made before them have no pipeline_stage.
const COLUMNS = "id, state, coalesce(pipeline_stage, stage) AS stage, execution_mode, affiliate_mode, cli_calls_budget, cli_calls_used, audit_json, note, created_at, updated_at";

export function batchVideoIds(db: Db, batchId: string): string[] {
  return z
    .array(z.object({ video_id: z.string() }))
    .parse(db.prepare("SELECT video_id FROM batch_videos WHERE batch_id = ? ORDER BY position").all(batchId))
    .map((r) => r.video_id);
}

function toBatch(db: Db, raw: unknown): Batch {
  const r = BatchRowSchema.parse(raw);
  let audit: ManagerAuditReport | null = null;
  if (r.audit_json !== null) {
    const parsed = ManagerAuditReportSchema.safeParse(JSON.parse(r.audit_json));
    audit = parsed.success ? parsed.data : null;
  }
  return {
    id: r.id,
    state: r.state,
    stage: r.stage,
    executionMode: r.execution_mode,
    affiliateMode: r.affiliate_mode === 1,
    videoIds: batchVideoIds(db, r.id),
    cliCallsUsed: r.cli_calls_used,
    cliCallsBudget: r.cli_calls_budget,
    audit,
    note: r.note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createBatch(
  db: Db,
  input: { videoIds: readonly string[]; manager: ManagerParams; affiliateMode: boolean },
  now: Date,
): string {
  const id = randomUUID();
  const at = now.toISOString();
  inTransaction(db, () => {
    db.prepare(
      `INSERT INTO batches (id, state, stage, pipeline_stage, execution_mode, affiliate_mode, cli_calls_budget, cli_calls_used, created_at, updated_at)
       VALUES (?, 'running', 'loader', 'loader', ?, ?, ?, 0, ?, ?)`,
    ).run(id, input.manager.executionMode, input.affiliateMode ? 1 : 0, input.manager.maxCliCallsPerBatch, at, at);
    const link = db.prepare("INSERT INTO batch_videos (batch_id, video_id, position) VALUES (?, ?, ?)");
    input.videoIds.forEach((videoId, i) => link.run(id, videoId, i));
  });
  return id;
}

export function getBatch(db: Db, id: string): Batch | null {
  const raw = db.prepare(`SELECT ${COLUMNS} FROM batches WHERE id = ?`).get(id);
  return raw === undefined ? null : toBatch(db, raw);
}

export function listBatches(db: Db, limit = 50): Batch[] {
  const safe = Math.min(200, Math.max(1, Math.trunc(limit)));
  return db.prepare(`SELECT ${COLUMNS} FROM batches ORDER BY created_at DESC, id DESC LIMIT ?`).all(safe).map((r) => toBatch(db, r));
}

export function setBatchProgress(db: Db, id: string, stage: BatchStage, state: BatchState, now: Date, note: string | null = null): void {
  const oldStage = stage === "editor" || stage === "rvs" ? "loader" : stage;
  db.prepare("UPDATE batches SET stage = ?, pipeline_stage = ?, state = ?, note = ?, updated_at = ? WHERE id = ?").run(oldStage, stage, state, note?.slice(0, 2000) ?? null, now.toISOString(), id);
}

export function setBatchAudit(db: Db, id: string, audit: ManagerAuditReport, now: Date): void {
  db.prepare("UPDATE batches SET audit_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(audit), now.toISOString(), id);
}
