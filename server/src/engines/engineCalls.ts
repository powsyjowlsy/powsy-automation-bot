import type { BotId, CliCallOutcome, EngineId, EngineReport, Hold } from "@powsy/shared";
import type { Db } from "../db/database.js";
import { readAgyBilling } from "./agyConfig.js";
import type { ClaudeStarter } from "./claudeStart.js";
import { EXTRA_USAGE_ON, type ClaudeUsage } from "./claudeUsage.js";
import { NOT_SIGNED_IN, callEngineOnce, type EngineAttempt, type EngineRequest, type EngineRunDeps, type EngineUsage, type ToolStart } from "./cli.js";
import { saysSignedOut } from "./detect.js";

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

/**
 * All work has to wait until the user has done something. So this is not an EngineSetupError:
 * code that goes on without an engine must let it through. `counted` is false when a check
 * found it, so that no call was taken from the batch's budget.
 */
export class WorkPausedError extends Error {
  constructor(
    message: string,
    readonly reason: Hold["reason"],
    readonly engine: EngineId,
    readonly counted: boolean,
  ) {
    super(message);
    this.name = "WorkPausedError";
  }
}

/** The engine found nobody signed in. */
export class SignInLostError extends WorkPausedError {
  constructor(message: string, engine: EngineId, counted = true) {
    super(message, "sign-in-lost", engine, counted);
    this.name = "SignInLostError";
  }
}

/** A failure that more tries won't fix without the user: credits switch, missing CLI. */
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

/** Returns the unit of a call that could do nothing, because nobody was signed in. */
export function giveBackCliCall(db: Db, batchId: string): void {
  db.prepare("UPDATE batches SET cli_calls_used = max(cli_calls_used - 1, 0) WHERE id = ?").run(batchId);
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
  readonly claudeStart: ClaudeStarter;
  readonly claudeUsage: Pick<ClaudeUsage, "ensure">;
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

async function findEngine(deps: EngineCallDeps, engine: EngineId): Promise<ToolStart> {
  if (engine === "claude-cli") {
    const claude = await deps.claudeStart();
    if (claude === null) throw new EngineSetupError("Claude Code was not found on this computer.");
    return claude;
  }
  const agy = await deps.findExecutable("agy");
  if (agy === null) throw new EngineSetupError("Antigravity CLI was not found on this computer.");
  return { command: agy };
}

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
 * One call. A tool can say in words the app doesn't know that nobody is signed in, or wait
 * for a sign-in until the time is up. So after a failure it is asked for its status, which is free.
 */
async function callOnce<T>(deps: EngineCallDeps, tool: ToolStart, req: EngineRequest<T>): Promise<EngineAttempt<T>> {
  const res = await callEngineOnce(deps, tool, req);
  if (res.ok || res.answered || res.outcome === "auth" || res.outcome === "quota" || req.signal?.aborted === true) return res;
  if (!(await saysSignedOut(deps.run, req.engine, tool, req.signal))) return res;
  return { ...res, outcome: "auth", message: NOT_SIGNED_IN, retryable: false };
}

/**
 * Calls an engine with retries, budget and ledger. Throws BudgetExhaustedError, QuotaError,
 * WorkPausedError, EngineSetupError or EngineFailedError; returns the checked answer.
 */
export async function callEngine<T>(deps: EngineCallDeps, ctx: CallContext, req: EngineRequest<T>): Promise<T> {
  const stopped = (): boolean => req.signal?.aborted === true;
  const tool = await findEngine(deps, req.engine);

  for (let attempt = 0; ; attempt++) {
    // Checked before every call, not just at startup: the settings can change any time.
    if (req.engine === "antigravity-cli") {
      const billing = await readAgyBilling(deps.readTextFile, deps.homeDir, deps.platform);
      if (billing.state !== "off") throw new EngineSetupError(`${billing.reason} Gemini was not called.`);
    } else if ((await deps.claudeUsage.ensure(req.signal)) === "on") {
      throw new WorkPausedError(`${EXTRA_USAGE_ON.problem} Claude was not called.`, "extra-usage", "claude-cli", false);
    }
    // Asking Claude takes a moment, and the app can be closed in it.
    if (stopped()) throw new EngineFailedError("Stopped because the app is shutting down.", "failed");
    if (!claimCliCall(deps.db, ctx.batchId)) {
      const row = deps.db.prepare("SELECT cli_calls_budget AS b FROM batches WHERE id = ?").get(ctx.batchId);
      const budget = typeof row?.["b"] === "number" ? row["b"] : 0;
      throw new BudgetExhaustedError(budget);
    }

    const startedAt = deps.now();
    const res = await callOnce(deps, tool, req);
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
    if (res.outcome === "auth") throw new SignInLostError(res.message, req.engine);
    if (!res.retryable || attempt >= ctx.maxRetries || stopped()) {
      throw new EngineFailedError(res.message, res.outcome);
    }
    ctx.onRetry?.(`Try ${attempt + 1} failed (${res.message}). Trying again.`);
    await deps.sleep(retryDelayMs(attempt), req.signal);
  }
}
