import { ConnectionsReportSchema, ENGINE_IDS, type Connection, type ConnectionState, type ConnectionsReport, type EngineId, type QuotaRow } from "@powsy/shared";
import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";
import { loadHold, setHold } from "../pipeline/hold.js";
import { hasOpenJobs } from "../pipeline/queue.js";
import { childEnv, type ChildEnv, type RunOptions, type RunResult } from "../proc/run.js";
import { CLAUDE_SIGN_IN, GEMINI_SIGN_IN, SignInWindowError, type SignInArgs, type SignInWindow, type SignInWindowOptions, type WindowEnd } from "../proc/signInWindow.js";
import type { ClaudeStarter } from "./claudeStart.js";
import { EXTRA_USAGE_ON, EXTRA_USAGE_UNKNOWN, type ClaudeUsage } from "./claudeUsage.js";
import { usesOwnPlan, type AccountMonitor, type ClaudeAccount, type ClaudeMethod, type GeminiAccount } from "./detect.js";
import { askGeminiQuota, costMessage, type ExtraUsage, type QuotaAnswer } from "./quota.js";

/*
 * Signing in and out of the two accounts from inside the app. One thing at a time: whoever
 * presses second is told to wait. What the page sees comes from the tools' own status
 * commands, never from how a window or a sign-out ended. The state is only in memory, so
 * after a restart the first engine check tells what is true.
 *
 * Every program start here is a fixed program with fixed arguments. Nothing that a tool
 * prints is passed on: all words the page gets are written in this file.
 */

/** A request that can't be done now, with a reason the user can read. The server answers with this status. */
export class ConnectionRequestError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "ConnectionRequestError";
  }
}

export interface ConnectionsDeps {
  readonly db: Db;
  readonly engines: AccountMonitor;
  readonly pipeline: { readonly releaseHold: () => Promise<void> };
  readonly worker: { readonly isRunning: () => boolean; readonly whenIdle: () => Promise<boolean>; readonly kick: () => void };
  readonly env: NodeJS.ProcessEnv;
  readonly claudeStart: ClaudeStarter;
  readonly claudeUsage: ClaudeUsage;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly openWindow: (options: SignInWindowOptions) => SignInWindow;
  readonly appVersion: string;
  readonly now: () => Date;
}

type Job = "sign-in" | "disconnect" | "switch";

/** The one sign-in or sign-out that is going on. */
interface Action {
  readonly engine: EngineId;
  /** Null until the tool is found: until then nothing has changed. */
  state: ConnectionState | null;
  /** Closes the sign-in window. */
  readonly stop: AbortController;
  /** What must have ended before the app closes: an open window or a sign-out. Never rejects. */
  tool: Promise<unknown>;
  /** Resolves when the action is over and the tools were asked again. Never rejects. */
  over: Promise<void>;
}

/** What to tell about the last action, for as long as the account stays in that state. */
interface Note {
  readonly state: ConnectionState;
  readonly detail: string;
  readonly fix?: string;
}

interface Tool {
  readonly command: string;
  readonly env: ChildEnv;
}

const SIGN_IN_LIMIT_MS = 10 * 60_000;
const SIGN_OUT_LIMIT_MS = 30_000;
/** What a sign-out prints is not read. */
const SMALL_OUTPUT = 64 * 1024;
const NO_QUOTA: QuotaAnswer = { rows: null, usedPlan: false };

const ACCOUNTS: Readonly<Record<EngineId, { name: string; tool: string; signIn: SignInArgs; signOut: readonly string[] }>> = {
  "claude-cli": { name: "Claude", tool: "Claude Code", signIn: CLAUDE_SIGN_IN, signOut: ["auth", "logout"] },
  "antigravity-cli": { name: "Gemini", tool: "Antigravity CLI", signIn: GEMINI_SIGN_IN, signOut: ["logout"] },
};

const WINDOW_STUCK = "The sign-in window didn't close. Please close it yourself.";
const WINDOW_FAILED = "The sign-in window could not be opened.";
const TRY_AGAIN = "Press Disconnect or Switch account to try again.";

/* ---------- Words for each state ---------- */

type Told = Pick<Connection, "state" | "detail" | "fix">;

const told = (state: ConnectionState, detail: string, fix: string | null = null): Told => ({ state, detail, fix });

const notInstalled = (engine: EngineId): Told =>
  told("not-installed", `${ACCOUNTS[engine].tool} was not found on this computer.`, "Install it as the setup guide shows, then press Check again.");

/** Switching accounts can't change a sign-in that a setting makes, so the setting is named. */
const WRONG_CLAUDE: Readonly<Record<Exclude<ClaudeMethod, "claude.ai">, readonly [string, string]>> = {
  api_key: [
    "Claude Code uses an API account, which is billed apart from your Claude plan.",
    "Press Switch account and choose your Claude plan. If this comes back, remove ANTHROPIC_API_KEY from Claude Code's settings on this computer.",
  ],
  api_key_helper: [
    "Claude Code gets an API key from a setting on this computer, which is billed apart from your Claude plan.",
    "Remove apiKeyHelper from Claude Code's settings on this computer, then press Check again. Switching accounts can't change it.",
  ],
  third_party: [
    "Claude Code uses a cloud account, which is billed apart from your Claude plan.",
    "Remove the settings that start with CLAUDE_CODE_USE_ from Claude Code's settings on this computer, then press Check again. Switching accounts can't change it.",
  ],
  oauth_token: [
    "Claude Code uses a token from a setting on this computer instead of your own sign-in.",
    "Remove CLAUDE_CODE_OAUTH_TOKEN and ANTHROPIC_AUTH_TOKEN from Claude Code's settings on this computer, then press Check again. Switching accounts can't change it.",
  ],
  other: ["Claude Code is signed in in a way this app doesn't know.", "Press Switch account and choose your Claude plan."],
};

const UNKNOWN_CLAUDE: Readonly<Record<Extract<ClaudeAccount, { state: "unknown" }>["why"], readonly [string, string]>> = {
  "no-folder": ["The app's own folder for Claude could not be made.", "Make sure the disk is not full and the data folder is not read-only. Then press Check again."],
  "not-started": ["Claude Code could not be started.", "Press Check again. If this stays, install Claude Code again."],
  "timed-out": ["Claude Code took too long to answer.", "Press Check again."],
  unreadable: ["Claude Code's answer could not be read.", "Update Claude Code, then press Check again."],
};

/** `extra` is null before Claude was asked. Then nothing is said about it. */
function claudePlanWords(extra: ExtraUsage | null): Told {
  const signedIn = "Signed in with your Claude plan.";
  switch (extra) {
    case "on":
      return told("connected", `Signed in, but Claude stays off for now. ${EXTRA_USAGE_ON.problem}`, EXTRA_USAGE_ON.fix);
    case "unknown":
      return told("connected", `${signedIn} ${EXTRA_USAGE_UNKNOWN.problem}`, EXTRA_USAGE_UNKNOWN.fix);
    default:
      return told("connected", signedIn);
  }
}

function claudeWords(account: ClaudeAccount, extra: ExtraUsage | null): Told {
  switch (account.state) {
    case "not-installed":
      return notInstalled("claude-cli");
    case "not-signed-in":
      return told("not-signed-in", "Claude is not signed in yet. All AI work needs it.");
    case "unknown":
      return told("unknown", ...UNKNOWN_CLAUDE[account.why]);
    case "signed-in":
      return account.method === "claude.ai" ? claudePlanWords(extra) : told("wrong-account", ...WRONG_CLAUDE[account.method]);
  }
}

function geminiWords(account: GeminiAccount): Told {
  switch (account.state) {
    case "not-installed":
      return notInstalled("antigravity-cli");
    case "not-signed-in":
      return told("not-signed-in", "Gemini is not signed in. It is optional: with it, videos are watched and heard.");
    case "unknown":
      return told("unknown", "Antigravity CLI did not say whether you are signed in.", "Update Antigravity CLI, then press Check again.");
    case "signed-in": {
      const { billing } = account;
      if (billing.state === "off") return told("connected", "Signed in with your Google AI plan.");
      if (billing.state === "wrong-account") return told("wrong-account", billing.reason, billing.fix);
      return told("connected", `Signed in, but Gemini stays off for now. ${billing.reason}`, billing.fix);
    }
  }
}

function wordsWhile(state: ConnectionState, engine: EngineId): Told {
  const { name } = ACCOUNTS[engine];
  switch (state) {
    case "signing-in":
      return told(state, "Finish in the window that opened. It closes by itself when you are done.");
    case "waiting-to-disconnect":
      return told(state, `Powsy finishes the current step first. Then it signs out of ${name}.`);
    case "disconnecting":
      return told(state, `Signing out of ${name}.`);
    default:
      return told(state, `Asking ${ACCOUNTS[engine].tool} whether you are signed in.`);
  }
}

/* ---------- The two connections ---------- */

const isSignedIn = (state: ConnectionState): boolean => state === "connected" || state === "wrong-account";

/** How a window ended, or why there was none. */
type WindowResult = WindowEnd | { readonly failed: string };

export class Connections {
  private action: Action | null = null;
  private resuming: Promise<void> | null = null;
  private refreshing: Promise<void> | null = null;
  private closing = false;
  /** Asking for the quota, and how to stop it. */
  private quotaRead: { readonly stop: AbortController; readonly over: Promise<unknown> } | null = null;
  /** What is left of the Google AI plan. For Claude, `claudeUsage` holds it. */
  private geminiQuota: readonly QuotaRow[] | null = null;
  /** Gemini's quota check cost something. It is not asked again until the app restarts. */
  private geminiQuotaCosts = false;
  private readonly notes = new Map<EngineId, Note>();

  constructor(private readonly deps: ConnectionsDeps) {}

  /** The last known state. Starts no program. */
  report(): ConnectionsReport {
    return ConnectionsReportSchema.parse({
      connections: ENGINE_IDS.map((engine) => this.connection(engine)),
      hold: loadHold(this.deps.db, this.deps.now()),
      appVersion: this.deps.appVersion,
    });
  }

  /** Asks both tools again, and how much quota is left. Leaves a sign-in or sign-out alone. */
  async refresh(): Promise<ConnectionsReport> {
    if (this.action === null && !this.isClosing()) {
      this.refreshing ??= this.askAll().finally(() => {
        this.refreshing = null;
      });
      await this.refreshing;
    }
    return this.report();
  }

  /** Opens the tool's own sign-in window. Answers before the user has signed in. */
  signIn(engine: EngineId): Promise<ConnectionsReport> {
    return this.begin(engine, "sign-in");
  }

  /** Signs out as soon as the step that is running has ended. */
  disconnect(engine: EngineId): Promise<ConnectionsReport> {
    return this.begin(engine, "disconnect");
  }

  /** Signs out, then opens the sign-in window. */
  switchAccount(engine: EngineId): Promise<ConnectionsReport> {
    return this.begin(engine, "switch");
  }

  /** Closes the sign-in window. Answers when it is gone and the tool was asked again. */
  async cancel(engine: EngineId): Promise<ConnectionsReport> {
    const { action } = this;
    if (action?.engine !== engine || action.state !== "signing-in") {
      throw new ConnectionRequestError(`There is no ${ACCOUNTS[engine].name} sign-in to cancel.`);
    }
    action.state = "checking";
    action.stop.abort();
    await action.over;
    return this.report();
  }

  /** Lets work go on after a pause. Never during a sign-out, because that would start the next step. */
  async resume(): Promise<ConnectionsReport> {
    this.refuseDuringAction();
    // Two tabs can press Resume at once. Both want the same, so both get the same answer.
    this.resuming ??= this.deps.pipeline.releaseHold().finally(() => {
      this.resuming = null;
    });
    await this.resuming;
    this.deps.worker.kick();
    return this.report();
  }

  /**
   * For closing the app: resolves when no sign-in window is open and no sign-out is running.
   * Stop the worker at the same time, or a sign-out that waits for its step goes on waiting.
   * After this nobody is signed out, and no window opens.
   */
  async stop(): Promise<void> {
    this.closing = true;
    this.quotaRead?.stop.abort();
    this.action?.stop.abort();
    await Promise.all([this.quotaRead?.over, this.deps.claudeUsage.pause(), this.action?.tool]);
  }

  /** Asked again after every wait, because the app can start closing at any time. */
  private isClosing(): boolean {
    return this.closing;
  }

  /* ---------- One action at a time ---------- */

  private refuseDuringAction(): void {
    if (this.isClosing()) throw new ConnectionRequestError("Powsy is closing.");
    if (this.action === null) return;
    const { name } = ACCOUNTS[this.action.engine];
    throw new ConnectionRequestError(
      this.action.state === "signing-in" ? `A ${name} sign-in is open. Finish it or press Cancel first.` : `Powsy is still busy with ${name}. Try again when that is done.`,
    );
  }

  /** Answers as soon as the action runs. How it goes is seen in the report. */
  private async begin(engine: EngineId, job: Job): Promise<ConnectionsReport> {
    this.refuseDuringAction();
    if (this.resuming !== null) throw new ConnectionRequestError("Powsy is getting back to work. Try again in a moment.");
    const action: Action = { engine, state: null, stop: new AbortController(), tool: Promise.resolve(), over: Promise.resolve() };
    // From here on every other request is refused, also while the tool is looked up.
    this.action = action;
    try {
      const tool = await this.prepare(engine, job);
      this.notes.delete(engine);
      if (engine === "antigravity-cli") this.geminiQuota = null;
      action.over = this.perform(action, job, tool);
    } catch (err) {
      this.endAction();
      throw err;
    }
    return this.report();
  }

  private endAction(): void {
    this.action = null;
    if (!this.isClosing()) this.deps.claudeUsage.resume();
  }

  /** Finds the tool. Refuses what makes no sense, but only after asking the tool again. */
  private async prepare(engine: EngineId, job: Job): Promise<Tool> {
    // The tool must not be asked for its quota while its account changes.
    this.quotaRead?.stop.abort();
    await this.quotaRead?.over;
    if (engine === "claude-cli") await this.deps.claudeUsage.pause();

    const { name } = ACCOUNTS[engine];
    let tool: Tool | null;
    try {
      tool = await this.findTool(engine);
    } catch (err) {
      // The app's own folder for Claude can't be made. The message says what to do.
      throw new ConnectionRequestError(err instanceof Error ? err.message : `${ACCOUNTS[engine].tool} could not be started.`);
    }
    if (tool === null) {
      await this.deps.engines.run({ deep: false });
      const { detail, fix } = notInstalled(engine);
      throw new ConnectionRequestError(`${detail} ${fix ?? ""}`.trim());
    }
    const refused = (): boolean => {
      const { state } = this.found(engine);
      return job === "sign-in" ? isSignedIn(state) : job === "disconnect" && state === "not-signed-in";
    };
    if (refused()) {
      await this.deps.engines.run({ deep: false });
      if (refused()) {
        throw new ConnectionRequestError(job === "sign-in" ? `${name} is already signed in. To use another account, press Switch account.` : `${name} is not signed in.`);
      }
    }
    if (this.isClosing()) throw new ConnectionRequestError("Powsy is closing.");
    return tool;
  }

  private async findTool(engine: EngineId): Promise<Tool | null> {
    if (engine === "claude-cli") return this.deps.claudeStart();
    const command = await this.deps.findExecutable("agy");
    return command === null ? null : { command, env: childEnv(this.deps.env) };
  }

  /** Never rejects: the page has its answer already, and sees the rest in the report. */
  private async perform(action: Action, job: Job, tool: Tool): Promise<void> {
    try {
      if (job !== "sign-in" && !(await this.signOut(action, tool))) return;
      if (job !== "disconnect") await this.signInWith(action, tool, job);
    } catch (err) {
      // For example the Bot log can't be written. A check that is cut off by closing is fine.
      if (!this.isClosing()) console.error(`Changing the ${ACCOUNTS[action.engine].name} sign-in went wrong:`, err);
    } finally {
      this.endAction();
    }
  }

  /** True when the tool says that nobody is signed in any more. */
  private async signOut(action: Action, tool: Tool): Promise<boolean> {
    const { engine } = action;
    const { name, signOut } = ACCOUNTS[engine];
    // Nothing may wait between this look and the sign-out, or a batch could start in between.
    if (hasOpenJobs(this.deps.db) || this.deps.worker.isRunning()) {
      this.pauseWork(engine);
      action.state = "waiting-to-disconnect";
      if (!(await this.deps.worker.whenIdle())) return false;
    }
    if (this.isClosing()) return false;

    action.state = "disconnecting";
    if (engine === "claude-cli") this.deps.claudeUsage.forget();
    // How the command ends says nothing for sure, so only the status that follows counts.
    const ended = this.deps.run(tool.command, { args: signOut, env: tool.env, timeoutMs: SIGN_OUT_LIMIT_MS, maxOutputBytes: SMALL_OUTPUT }).then(
      () => undefined,
      () => undefined,
    );
    action.tool = ended;
    await ended;
    if (this.isClosing()) return false;

    await this.check(engine);
    const { state, fix } = this.found(engine);
    if (isSignedIn(state)) {
      this.notes.set(engine, { state, detail: `Signing out didn't work. ${name} is still signed in.`, fix: fix ?? TRY_AGAIN });
      return false;
    }
    // A batch can have started just before the account was gone.
    if (hasOpenJobs(this.deps.db)) this.pauseWork(engine);
    return state === "not-signed-in";
  }

  /** The hold for a sign-out. Work that already waits for Claude goes on waiting for Claude. */
  private pauseWork(engine: EngineId): void {
    const { db, now } = this.deps;
    const earlier = loadHold(db, now());
    if (earlier === null || (earlier.engine !== engine && engine === "claude-cli")) setHold(db, "disconnect", engine, now());
  }

  private async signInWith(action: Action, tool: Tool, job: Job): Promise<void> {
    if (this.isClosing()) return;
    const { engine } = action;
    action.state = "signing-in";
    if (engine === "claude-cli") this.deps.claudeUsage.forget();
    const window = this.showWindow(action, tool);
    action.tool = window;
    const end = await window;
    if (this.isClosing()) return;
    action.state = "checking";
    await this.check(engine);

    const { state } = this.found(engine);
    // When the tool doesn't say whether it worked, its own problem is shown, not a guess.
    if (end === "stop-failed" || state === "not-signed-in") this.notes.set(engine, { state, detail: this.wordsAfter(end, engine, job) });
  }

  /** Never rejects. A window that failed or that is still there is written down, also when the app is closing. */
  private async showWindow(action: Action, tool: Tool): Promise<WindowResult> {
    const { name, signIn } = ACCOUNTS[action.engine];
    let end: WindowResult;
    try {
      end = await this.deps.openWindow({ tool: tool.command, args: signIn, env: tool.env, timeoutMs: SIGN_IN_LIMIT_MS, signal: action.stop.signal }).done;
    } catch (err) {
      end = { failed: err instanceof SignInWindowError ? err.message : WINDOW_FAILED };
    }
    const problem = end === "stop-failed" ? WINDOW_STUCK : typeof end === "object" ? end.failed : null;
    if (problem !== null) this.log(`${name}: ${problem}`);
    return end;
  }

  private wordsAfter(end: WindowResult, engine: EngineId, job: Job): string {
    if (typeof end === "object") return end.failed;
    switch (end) {
      case "stop-failed":
        return WINDOW_STUCK;
      case "timed-out":
        return "The sign-in took longer than 10 minutes, so its window was closed.";
      case "closed":
        return "The window closed before the sign-in was finished.";
      case "cancelled":
        return job === "switch" ? `The sign-in was cancelled, so ${ACCOUNTS[engine].name} is disconnected.` : "The sign-in was cancelled.";
    }
  }

  /** Asks both tools after `engine` changed. The engine report the rest of the app uses is new as well. */
  private async check(engine: EngineId): Promise<void> {
    await this.deps.engines.run({ deep: false, changed: engine });
  }

  private log(message: string): void {
    try {
      appendLog(this.deps.db, { bot: "system", level: "warn", kind: "warning", message }, this.deps.now());
    } catch (err) {
      console.error(message, err);
    }
  }

  /* ---------- Quota ---------- */

  private async askAll(): Promise<void> {
    this.notes.clear();
    await this.deps.engines.run({ deep: false });
    if (this.action !== null || this.isClosing()) return;
    const stop = new AbortController();
    const over = Promise.all([this.deps.claudeUsage.read(stop.signal), this.readGeminiQuota(stop.signal)]);
    const read = { stop, over };
    this.quotaRead = read;
    await over;
    this.quotaRead = null;
  }

  /** Keeps what is left of the plan, or nothing when the tool doesn't tell. Never rejects. */
  private async readGeminiQuota(signal: AbortSignal): Promise<void> {
    const answer = await this.askGemini(signal);
    if (answer.usedPlan) {
      this.geminiQuotaCosts = true;
      this.log(costMessage("Gemini"));
    }
    if (!signal.aborted || answer.usedPlan) this.geminiQuota = answer.rows;
  }

  private async askGemini(signal: AbortSignal): Promise<QuotaAnswer> {
    if (this.geminiQuotaCosts || !usesOwnPlan(this.deps.engines, "antigravity-cli")) return NO_QUOTA;
    try {
      const agy = await this.deps.findExecutable("agy");
      return agy === null || signal.aborted ? NO_QUOTA : await askGeminiQuota(this.deps.run, agy, signal);
    } catch {
      return NO_QUOTA; // It could not be looked for. The page says that nothing is reported.
    }
  }

  /* ---------- What the page sees ---------- */

  private connection(engine: EngineId): Connection {
    const doing = this.action?.engine === engine ? this.action.state : null;
    if (doing !== null) return { engine, ...wordsWhile(doing, engine), signInEndsAt: null, quota: null };
    const found = this.found(engine);
    const note = this.notes.get(engine);
    const words = note?.state === found.state ? { ...found, detail: note.detail, fix: note.fix ?? found.fix } : found;
    if (found.state !== "connected") return { engine, ...words, signInEndsAt: null, quota: null };
    const claude = engine === "claude-cli";
    const rows = claude ? this.deps.claudeUsage.rows() : this.geminiQuota;
    return { engine, ...words, signInEndsAt: claude ? this.claudeEndsAt() : null, quota: rows === null ? null : [...rows] };
  }

  /** What the tool said when it was last asked. */
  private found(engine: EngineId): Told {
    const accounts = this.deps.engines.accounts();
    const claude = accounts?.["claude-cli"] ?? null;
    const gemini = accounts?.["antigravity-cli"] ?? null;
    if (engine === "claude-cli") return claude === null ? wordsWhile("checking", engine) : claudeWords(claude, this.deps.claudeUsage.extra());
    return gemini === null ? wordsWhile("checking", engine) : geminiWords(gemini);
  }

  private claudeEndsAt(): string | null {
    const claude = this.deps.engines.accounts()?.["claude-cli"];
    return claude?.state === "signed-in" ? claude.endsAt : null;
  }
}
