import { z } from "zod";
import { EngineIdSchema } from "./engines.js";
import { ManagerAuditReportSchema } from "./manager.js";

/**
 * A batch is one "Run everything" press: a set of videos taken through the pipeline
 * together, with one AI call budget (the Manager's maxCliCallsPerBatch).
 *
 * Stages run in order. The Video Editor and RVS Revise stages arrive in phase 5;
 * until then the Loader's output goes straight to the SEO Caption bot.
 */
export const BATCH_STAGES = ["loader", "seo", "scheduler", "manager", "finished"] as const;
export const BatchStageSchema = z.enum(BATCH_STAGES);
export type BatchStage = z.infer<typeof BatchStageSchema>;

/**
 * - running: jobs are queued or running.
 * - waiting: step-by-step mode finished a stage and waits for Continue.
 * - done: every stage finished. The audit says whether posting may go ahead.
 * - failed: the batch stopped, for example when the AI call budget ran out.
 */
export const BatchStateSchema = z.enum(["running", "waiting", "done", "failed"]);
export type BatchState = z.infer<typeof BatchStateSchema>;

export const BatchSchema = z.object({
  id: z.string().min(1),
  state: BatchStateSchema,
  stage: BatchStageSchema,
  executionMode: z.enum(["run-all", "step-by-step"]),
  affiliateMode: z.boolean(),
  videoIds: z.array(z.string().min(1)),
  cliCallsUsed: z.number().int().nonnegative(),
  cliCallsBudget: z.number().int().positive(),
  audit: ManagerAuditReportSchema.nullable(),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Batch = z.infer<typeof BatchSchema>;

/** Body of POST /api/batches. Leave videoIds out to take every video that is waiting. */
export const RunBatchRequestSchema = z.strictObject({
  videoIds: z.array(z.string().min(1).max(64)).min(1).max(200).optional(),
});
export type RunBatchRequest = z.infer<typeof RunBatchRequestSchema>;

/** App-wide switches that belong to no single bot. */
export const AppSettingsSchema = z.strictObject({
  /** Adds the affiliate link or code and the disclosure tag to every caption. */
  affiliateMode: z.boolean(),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;
export const DEFAULT_APP_SETTINGS: AppSettings = { affiliateMode: false };

/**
 * How one AI CLI call ended. Every call counts against the batch budget, whatever
 * its outcome, because the subscription was used either way.
 */
export const CliCallOutcomeSchema = z.enum(["ok", "timeout", "quota", "auth", "bad-output", "failed"]);
export type CliCallOutcome = z.infer<typeof CliCallOutcomeSchema>;

export const CliCallSchema = z.object({
  id: z.number().int().positive(),
  batchId: z.string().nullable(),
  bot: z.string(),
  engine: EngineIdSchema,
  videoId: z.string().nullable(),
  startedAt: z.iso.datetime(),
  durationMs: z.number().int().nonnegative(),
  outcome: CliCallOutcomeSchema,
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});
export type CliCall = z.infer<typeof CliCallSchema>;
