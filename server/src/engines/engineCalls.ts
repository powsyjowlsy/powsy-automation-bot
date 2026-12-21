import type { BotId, CliCallOutcome, EngineId, EngineReport } from "@powsy/shared";
import type { Db } from "../db/database.js";
import { readAgyCredits } from "./agyConfig.js";
import { callEngineOnce, type EngineRequest, type EngineRunDeps, type EngineUsage } from "./cli.js";

/*
 * The quota guard. Every AI CLI call, retries included, first claims one unit of its
 * batch's budget (the Manager's maxCliCallsPerBatch) with a single conditional
 * UPDATE, so two workers can never overspend it. Then the call is written to the
 * cli_calls ledger with its outcome and token counts.
 */

export class BudgetExhaustedError extends Error {
  constructor(readonly budget: number) {
    super(`The AI call budget for this batch (${budget} calls) is used up. Raise maxCliCallsPerBatch in Bot Manager, then run again.`);
    this.name = "BudgetExhaustedError";
  }
}

/** The subscription's quota ran out. The job waits until `resetAt` instead of retrying. */
export class QuotaError extends Error {
  constructor(
    message: string,
    readonly engine: EngineId,
    readonly resetAt: Date | null,
  ) {
    super(message);
    this.name = "QuotaError";
  }
}

/** A failure that more tries won't fix without the user: sign-in, credits switch, missing CLI. */
export class EngineSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EngineSetupError";
  }
}

/** The call kept failing after every allowed retry. */
export class EngineFailedError extends Error {
  constructor(
    message: string,
    readonly outcome: CliCallOutcome,
  ) {
    super(message);
    this.name = "EngineFailedError";
  }
}

export function claimCliCall(db: Db, batchId: string): boolean {
  const res = db
    .prepare("UPDATE batches SET cli_calls_used = cli_calls_used + 1 WHERE id = ? AND cli_calls_used < cli_calls_budget")
    .run(batchId);
  return Number(res.changes) === 1;
}

export interface CallRecord {
  readonly batchId: string;
  readonly bot: BotId;
  readonly engine: EngineId;
  readonly videoId: string | null;
  readonly startedAt: Date;
  readonly durationMs: number;
  readonly outcome: CliCallOutcome;
  readonly usage: EngineUsage;
  readonly detail: string | null;
}

export function recordCliCall(db: Db, r: CallRecord): void {
  db.prepare(
    `INSERT INTO cli_calls (batch_id, bot, engine, video_id, started_at, duration_ms, outcome, input_tokens, output_tokens, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    r.batchId,
    r.bot,
    r.engine,
    r.videoId,
    r.startedAt.toISOString(),
    Math.round(r.durationMs),
    r.outcome,
    r.usage.inputTokens,
    r.usage.outputTokens,
    r.detail === null ? null : r.detail.slice(0, 500),
  );
}

export interface EngineCallDeps extends EngineRunDeps {
  readonly db: Db;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly readTextFile: (file: string) => Promise<string>;
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
  /** Waits between retries. Tests pass a no-op. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface CallContext {
  readonly batchId: string;
  readonly bot: BotId;
  readonly videoId: string | null;
  /** The Manager's maxRetriesPerBot: extra tries after the first. */
  readonly maxRetries: number;
  readonly onRetry?: (message: string) => void;
}

const EXECUTABLE: Readonly<Record<EngineId, string>> = { "claude-cli": "claude", "antigravity-cli": "agy" };

/** 2 s, 4 s, 8 s... plus up to 1 s of jitter, capped at 30 s. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  return Math.min(30_000, 2000 * 2 ** attempt) + Math.floor(random() * 1000);
}

/**
 * Picks the engine a bot will really use. Antigravity is experimental: when it isn't
 * ready the bot falls back to Claude, and the reason is returned for the log.
 */
export function chooseEngine(assigned: EngineId, report: EngineReport): { engine: EngineId; fallbackReason: string | null } {
  if (assigned === "antigravity-cli" && !report.engines["antigravity-cli"]) {
    return { engine: "claude-cli", fallbackReason: "Gemini (Antigravity CLI) isn't ready, so Claude is doing this step." };
  }
  return { engine: assigned, fallbackReason: null };
}

/**
 * Calls an engine with retries, budget and ledger. Throws BudgetExhaustedError,
 * QuotaError, EngineSetupError or EngineFailedError; returns the checked answer.
 */
export async function callEngine<T>(deps: EngineCallDeps, ctx: CallContext, req: EngineRequest<T>): Promise<T> {
  const exe = await deps.findExecutable(EXECUTABLE[req.engine]);
  if (exe === null) throw new EngineSetupError(`${EXECUTABLE[req.engine]} was not found on PATH.`);

  for (let attempt = 0; ; attempt++) {
    // Checked before every agy call, not just at startup: the setting can change any time.
    if (req.engine === "antigravity-cli") {
      const credits = await readAgyCredits(deps.readTextFile, deps.homeDir, deps.platform);
      if (credits.state !== "off") {
        throw new EngineSetupError("Antigravity's Use AI Credits setting is not confirmed off, so Gemini was not called.");
      }
    }
    if (!claimCliCall(deps.db, ctx.batchId)) {
      const row = deps.db.prepare("SELECT cli_calls_budget AS b FROM batches WHERE id = ?").get(ctx.batchId);
      const budget = typeof row?.["b"] === "number" ? row["b"] : 0;
      throw new BudgetExhaustedError(budget);
    }

    const startedAt = deps.now();
    const res = await callEngineOnce(deps, exe, req);
    recordCliCall(deps.db, {
      batchId: ctx.batchId,
      bot: ctx.bot,
      engine: req.engine,
      videoId: ctx.videoId,
      startedAt,
      durationMs: res.durationMs,
      outcome: res.ok ? "ok" : res.outcome,
      usage: res.usage,
      detail: res.ok ? null : res.message,
    });
    if (res.ok) return res.value;

    if (res.outcome === "quota") throw new QuotaError(res.message, req.engine, res.resetAt);
    if (res.outcome === "auth") throw new EngineSetupError(res.message);
    if (!res.retryable || attempt >= ctx.maxRetries || req.signal?.aborted === true) {
      throw new EngineFailedError(res.message, res.outcome);
    }
    ctx.onRetry?.(`Try ${attempt + 1} failed (${res.message}). Trying again.`);
    await deps.sleep(retryDelayMs(attempt), req.signal);
  }
}
