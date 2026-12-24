import type { QuotaRow } from "@powsy/shared";
import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";
import type { RunOptions, RunResult } from "../proc/run.js";
import type { ClaudeStarter } from "./claudeStart.js";
import { NO_CLAUDE_ANSWER, askClaudeQuota, costMessage, type ClaudeAnswer, type ExtraUsage } from "./quota.js";

/*
 * What Claude says about the plan: how much of it is left, and whether usage credits (extra
 * usage) are on. With those on, Claude goes on past the plan's limits and bills that apart, so
 * it gets no work until they are off. The app only reads the setting and never changes it.
 *
 * One answer is shared by the whole app, because each question starts Claude Code once.
 */

const SETTINGS = "in Claude under Settings > Usage, at https://claude.ai/settings/usage";

/** What the engine check and the Claude card say about it. */
export const EXTRA_USAGE_ON = {
  problem: "Usage credits (also called extra usage) are on in Claude, so work past your plan's limits costs extra.",
  fix: `Turn off "Usage credits" ${SETTINGS}, then press Check again. Powsy never changes this setting itself.`,
} as const;
export const EXTRA_USAGE_UNKNOWN = {
  problem: "Powsy couldn't check whether usage credits (also called extra usage) are on in Claude.",
  fix: `To use only your plan, make sure that "Usage credits" is off ${SETTINGS}.`,
} as const;

/** An answer is used again for this long. */
const RECENT_MS = 10 * 60_000;

export interface ClaudeUsageDeps {
  readonly db: Db;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly claudeStart: ClaudeStarter;
  /** An empty folder of the app, to start Claude in. */
  readonly folder: string;
  /** Only an account that is used through its own plan is asked. */
  readonly mayAsk: () => boolean;
  readonly now: () => Date;
}

interface Reading {
  readonly rows: readonly QuotaRow[] | null;
  readonly extra: ExtraUsage;
  readonly at: number;
}

export class ClaudeUsage {
  private last: Reading | null = null;
  /** A question used some of the plan, so no other is asked until the app restarts. */
  private costs = false;
  /** Aborted while nothing may be asked. */
  private paused = new AbortController();
  private readonly open = new Set<Promise<void>>();

  constructor(private readonly deps: ClaudeUsageDeps) {}

  /** What is left of the plan. Null when Claude didn't tell. */
  rows(): readonly QuotaRow[] | null {
    return this.last?.rows ?? null;
  }

  /** Whether usage credits are on, as Claude last said. Null when it was not asked. */
  extra(): ExtraUsage | null {
    return this.costs ? "unknown" : (this.last?.extra ?? null);
  }

  /** Asks Claude now. Never rejects. A question that is stopped leaves the last answer as it was. */
  async read(signal?: AbortSignal): Promise<void> {
    const stop = signal === undefined ? this.paused.signal : AbortSignal.any([signal, this.paused.signal]);
    if (stop.aborted || this.costs || !this.deps.mayAsk()) return;
    const question = this.ask(stop);
    this.open.add(question);
    await question;
    this.open.delete(question);
  }

  /**
   * For just before Claude gets work: asks unless there is a recent answer. "On" is always asked
   * again, because the user may just have turned it off.
   */
  async ensure(signal?: AbortSignal): Promise<ExtraUsage | null> {
    if (this.last === null || this.last.extra === "on" || !this.isRecent(this.last)) await this.read(signal);
    return this.extra();
  }

  /** Stops open questions and asks nothing until `resume`. Resolves when none is running. */
  async pause(): Promise<void> {
    this.paused.abort();
    await Promise.all(this.open);
  }

  resume(): void {
    if (this.paused.signal.aborted) this.paused = new AbortController();
  }

  /** For when another account may be signed in from now on. */
  forget(): void {
    this.last = null;
  }

  private isRecent(reading: Reading): boolean {
    const age = this.deps.now().getTime() - reading.at;
    return age >= 0 && age < RECENT_MS;
  }

  private async ask(stop: AbortSignal): Promise<void> {
    const answer = await this.answer(stop);
    if (answer.usedPlan) {
      this.costs = true;
      this.last = null;
      this.log(costMessage("Claude"));
      return;
    }
    if (stop.aborted) return;
    const { last } = this;
    // No answer at all right after "on" doesn't show that it was turned off.
    const stillOn = answer === NO_CLAUDE_ANSWER && last?.extra === "on" && this.isRecent(last);
    this.last = stillOn ? { ...last, rows: answer.rows } : { rows: answer.rows, extra: answer.extraUsage, at: this.deps.now().getTime() };
  }

  private async answer(stop: AbortSignal): Promise<ClaudeAnswer> {
    const { run, claudeStart, folder } = this.deps;
    try {
      const claude = await claudeStart();
      return claude === null || stop.aborted ? NO_CLAUDE_ANSWER : await askClaudeQuota(run, claude, folder, stop);
    } catch {
      return NO_CLAUDE_ANSWER; // Claude's own folder can't be made. The engine check says so already.
    }
  }

  private log(message: string): void {
    try {
      appendLog(this.deps.db, { bot: "system", level: "warn", kind: "warning", message }, this.deps.now());
    } catch (err) {
      console.error(message, err);
    }
  }
}
