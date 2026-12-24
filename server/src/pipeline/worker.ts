import { appendLog } from "../db/botLog.js";
import { inTransaction, type Db } from "../db/database.js";
import { BudgetExhaustedError, EngineFailedError, EngineSetupError, QuotaError, WorkPausedError, giveBackCliCall, retryDelayMs } from "../engines/engineCalls.js";
import { MediaError } from "../media/probe.js";
import { loadBotSettings } from "../settings/botSettings.js";
import { holdMessage, holdRemedy, loadHold, setHold } from "./hold.js";
import type { Pipeline } from "./orchestrator.js";
import { claimNextJob, completeJob, failJob, getJob, parkJob, requeueInterruptedJobs, requeueJob, retryJobLater, type Job } from "./queue.js";

/*
 * Runs queued jobs one at a time, so the subscriptions see one AI call at a time and
 * FFmpeg never competes with itself for the CPU. Checks the queue every `pollMs`, and
 * at once when kicked (new batch, Continue, Resume). Takes nothing while work is on hold.
 */

/** A job holds its lease this long. Longer than any single step, so it isn't retaken. */
const LEASE_MS = 45 * 60_000;
/** When the CLI didn't say when its quota resets. */
const DEFAULT_QUOTA_WAIT_MS = 60 * 60_000;

export interface WorkerOptions {
  readonly db: Db;
  readonly pipeline: Pipeline;
  readonly now: () => Date;
  readonly pollMs?: number;
}

const pad = (n: number): string => String(n).padStart(2, "0");

export class Worker {
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null;
  /** Resolves when the job that is running ends, however it ends. Null: none is running. */
  private running: Promise<void> | null = null;
  private readonly controller = new AbortController();
  private stopped = false;

  constructor(private readonly opts: WorkerOptions) {}

  start(): void {
    const n = requeueInterruptedJobs(this.opts.db, this.opts.now());
    if (n > 0) {
      appendLog(this.opts.db, { bot: "system", level: "warn", kind: "warning", message: `${n} job${n === 1 ? " was" : "s were"} cut off by a restart and will run again.` });
    }
    this.timer = setInterval(() => {
      this.kick();
    }, this.opts.pollMs ?? 2000);
    this.timer.unref();
    this.kick();
  }

  /** Runs jobs until none is due. Safe to call any time; overlapping calls share one run. */
  kick(): void {
    if (this.stopped || this.busy !== null) return;
    this.busy = (async () => {
      try {
        while (!this.stopped && (await this.runOnce())) {
          // keep going while jobs are due
        }
      } catch (err) {
        console.error("Worker stopped on an unexpected error:", err);
      } finally {
        this.busy = null;
      }
    })();
  }

  /** Stops taking jobs, cancels the running one and waits for it to wind down. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.controller.abort();
    await this.busy;
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  /**
   * Waits until no job is running. Set a hold first, or the next job can start right after.
   * False when the app is closing: the job may then have been cut off.
   */
  async whenIdle(): Promise<boolean> {
    while (this.running !== null) await this.running;
    return !this.stopped;
  }

  /** Claims and runs one due job. Returns false when nothing was due or work is on hold. */
  async runOnce(): Promise<boolean> {
    const { db, now } = this.opts;
    if (loadHold(db, now()) !== null) return false;
    const job = claimNextJob(db, now(), LEASE_MS);
    if (job === null) return false;
    let ended = (): void => undefined;
    this.running = new Promise((resolve) => {
      ended = resolve;
    });
    try {
      return await this.runJob(job);
    } finally {
      this.running = null;
      ended();
    }
  }

  /** Returns false when the app is closing. */
  private async runJob(job: Job): Promise<boolean> {
    const { db, pipeline, now } = this.opts;
    try {
      await pipeline.runJob(job, this.controller.signal);
      completeJob(db, job.id, now());
    } catch (err) {
      if (err instanceof WorkPausedError) {
        // Also when the app is closing, so that the next start doesn't ask again.
        this.pauseWork(job, err);
      } else if (this.controller.signal.aborted) {
        // Shutting down: leave it "running"; startup puts it back in the queue.
        return false;
      } else {
        this.handleFailure(job, err);
      }
    }
    pipeline.afterJob(getJob(db, job.id) ?? job);
    return true;
  }

  /** Undoes the job's try and puts all work on hold, in one step, so neither can be lost. */
  private pauseWork(job: Job, why: WorkPausedError): void {
    const { db, now } = this.opts;
    const at = now();
    const hold = inTransaction(db, () => {
      if (why.counted && job.batchId !== null) giveBackCliCall(db, job.batchId);
      requeueJob(db, job.id, why.message, at);
      // Work that already waits for Claude can't go on, whatever happens to Gemini.
      const earlier = loadHold(db, at);
      return earlier !== null && (earlier.engine === "claude-cli" || earlier.engine === why.engine) ? earlier : setHold(db, why.reason, why.engine, at);
    });
    appendLog(db, { bot: job.bot, level: "warn", kind: "warning", message: `${holdMessage(hold)} ${holdRemedy(hold)}`, videoId: job.videoId }, at);
  }

  private handleFailure(job: Job, err: unknown): void {
    const { db, pipeline, now } = this.opts;
    const at = now();
    const message = err instanceof Error ? err.message : String(err);

    if (err instanceof QuotaError) {
      const until = err.resetAt ?? new Date(at.getTime() + DEFAULT_QUOTA_WAIT_MS);
      parkJob(db, job.id, until, message, at);
      const engine = err.engine === "claude-cli" ? "your Claude plan" : "your Google AI plan";
      appendLog(db, {
        bot: job.bot,
        level: "warn",
        kind: "warning",
        message: `The usage limit of ${engine} is reached. Waiting until ${pad(until.getHours())}:${pad(until.getMinutes())} to try again.`,
        videoId: job.videoId,
      });
      return;
    }
    if (err instanceof BudgetExhaustedError) {
      failJob(db, job.id, message, at);
      pipeline.onJobFailed(job, message, true);
      return;
    }
    if (err instanceof EngineSetupError || err instanceof EngineFailedError || err instanceof MediaError) {
      // Retrying won't help (setup, bad media) or already happened (engine retries).
      failJob(db, job.id, message, at);
      pipeline.onJobFailed(job, message, false);
      return;
    }

    const maxRetries = loadBotSettings(db, "manager").params.maxRetriesPerBot;
    if (job.attempts <= maxRetries) {
      retryJobLater(db, job.id, new Date(at.getTime() + retryDelayMs(job.attempts - 1)), message, at);
      appendLog(db, { bot: job.bot, level: "warn", kind: "warning", message: `Try ${job.attempts} failed (${message}). Trying again.`, videoId: job.videoId });
      return;
    }
    failJob(db, job.id, message, at);
    pipeline.onJobFailed(job, `Failed after ${job.attempts} tries: ${message}`, false);
  }
}
