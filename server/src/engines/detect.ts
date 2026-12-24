import {
  BLOCKED_API_KEY_VARS,
  type EngineCheck,
  type EngineCheckId,
  type EngineReport,
  type EngineId,
} from "@powsy/shared";
import { z } from "zod";
import { readEnv, type RunOptions, type RunResult } from "../proc/run.js";
import { readAgyBilling, type AgyBilling } from "./agyConfig.js";
import type { ClaudeStart, ClaudeStarter } from "./claudeStart.js";
import { EXTRA_USAGE_ON, EXTRA_USAGE_UNKNOWN } from "./claudeUsage.js";
import type { ToolStart } from "./cli.js";
import type { ExtraUsage } from "./quota.js";
import { readTime } from "./toolTime.js";

/**
 * AI Engines preflight. Checks, without spending quota unless asked:
 * - no API key variables are set (they would switch a CLI to paid API billing)
 * - Claude Code is installed and signed in with a Claude plan (required)
 * - Usage credits are off in the Claude account, once Claude was asked (required)
 * - FFmpeg and ffprobe are installed (required)
 * - Antigravity CLI (`agy`) is signed in (optional, experimental). Signed in counts as ready:
 *   the first real call is the test, and the pipeline falls back to Claude if it fails.
 *   A "deep" run sends one test prompt for anyone who wants to check sooner.
 * - Antigravity can only use the Google AI plan: no paid credits, Google Cloud account or
 *   API key (agy is only used while that is so)
 * No local AI model is used: speech is understood by Gemini through agy.
 * Account details printed by the CLIs (emails, org names) are never copied into the report.
 */

export interface DetectDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  /** The user's home folder, where Antigravity keeps its settings. */
  readonly homeDir: string;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly claudeStart: ClaudeStarter;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly readTextFile: (file: string) => Promise<string>;
  readonly now?: () => Date;
}

export interface MonitorDeps extends DetectDeps {
  /** What Claude last said about usage credits. Null: it was not asked yet. Starts no program. */
  readonly extraUsage: () => ExtraUsage | null;
}

export interface DetectOptions {
  /** Send one short test prompt to Antigravity CLI. Uses a little Google AI plan quota. */
  readonly deep: boolean;
  /** Result of the last test prompt, reused by quick runs while agy is still signed in. */
  readonly previousAntigravity?: EngineCheck | null;
}

const CLAUDE_SETUP_URL = "https://code.claude.com/docs/en/setup";
/** Arguments for a one-shot headless agy prompt. Phase 2 jobs use the same base flags. */
export const AGY_PROMPT_ARGS = (prompt: string): string[] => ["-p", prompt, "--output-format", "json", "--no-server"];

const AGY_ISSUE_URL = "https://github.com/google-antigravity/antigravity-cli/issues/76";
const SMALL_OUTPUT = 64 * 1024;

function check(
  id: EngineCheckId,
  label: string,
  required: boolean,
  status: EngineCheck["status"],
  detail: string,
  fix: string | null = null,
): EngineCheck {
  return { id, label, required, status, detail, fix };
}

/** For a program that was not found. */
const missing = (...parts: Parameters<typeof check>): EngineCheck => ({ ...check(...parts), missing: true });

/* ---------- API key variables ---------- */

function apiKeyCheck(env: NodeJS.ProcessEnv): EngineCheck {
  const label = "No API keys in the environment";
  const set = BLOCKED_API_KEY_VARS.filter((name) => (readEnv(env, name) ?? "").trim().length > 0);
  if (set.length === 0) {
    return check("api-keys-env", label, true, "ok", "No API key variables are set, so AI work uses your Claude plan and your Google AI plan.");
  }
  return check(
    "api-keys-env",
    label,
    true,
    "fail",
    `${set.join(" and ")} ${set.length === 1 ? "is" : "are"} set. A CLI that sees one bills API usage instead of your Claude plan or your Google AI plan.`,
    `Remove ${set.join(" and ")} from your environment variables, then restart the app.`,
  );
}

/* ---------- FFmpeg ---------- */

function ffmpegFix(platform: NodeJS.Platform): string {
  return platform === "darwin"
    ? "Install FFmpeg with Homebrew (brew install ffmpeg), then press Check again."
    : platform === "win32"
      ? "Install FFmpeg (winget install Gyan.FFmpeg.Essentials), then press Check again."
      : "Install FFmpeg with your package manager, then press Check again.";
}

async function toolCheck(deps: DetectDeps, id: "ffmpeg" | "ffprobe"): Promise<EngineCheck> {
  const label = id === "ffmpeg" ? "FFmpeg is installed" : "ffprobe is installed";
  const fix = ffmpegFix(deps.platform);
  const exe = await deps.findExecutable(id);
  if (exe === null) return missing(id, label, true, "fail", `${id} was not found on this computer.`, fix);
  try {
    const res = await deps.run(exe, { args: ["-version"], timeoutMs: 10_000, maxOutputBytes: SMALL_OUTPUT });
    const firstLine = res.stdout.split(/\r?\n/, 1)[0]?.trim() ?? "";
    return res.exitCode === 0 && firstLine.length > 0
      ? check(id, label, true, "ok", firstLine.slice(0, 120))
      : check(id, label, true, "fail", `${id} -version did not succeed.`, fix);
  } catch {
    return check(id, label, true, "fail", `${id} could not be started.`, fix);
  }
}

/* ---------- Accounts ---------- */

/** The ways Claude Code can be signed in, as its status command names them. */
const CLAUDE_METHODS = ["claude.ai", "oauth_token", "api_key", "api_key_helper", "third_party"] as const;
/** `other` stands for a name this app doesn't know. The name itself is not kept. */
const ClaudeMethodSchema = z.enum([...CLAUDE_METHODS, "other"]).catch("other");
export type ClaudeMethod = z.infer<typeof ClaudeMethodSchema>;

/** What Claude Code said about its own sign-in. `unknown` must never be shown as signed out. */
export type ClaudeAccount =
  | { readonly state: "not-installed" | "not-signed-in" }
  | { readonly state: "signed-in"; readonly method: ClaudeMethod; readonly endsAt: string | null }
  | { readonly state: "unknown"; readonly why: "no-folder" | "not-started" | "timed-out" | "unreadable" };

/** What Antigravity CLI said about its own sign-in, and what its settings let it bill. */
export type GeminiAccount =
  | { readonly state: "not-installed" | "not-signed-in" | "unknown" }
  | { readonly state: "signed-in"; readonly billing: AgyBilling };

export interface Accounts {
  readonly "claude-cli": ClaudeAccount;
  /** Null when it was not asked: a test prompt says nothing about the sign-in. */
  readonly "antigravity-cli": GeminiAccount | null;
}

const onClaudePlan = (account: ClaudeAccount | undefined): boolean => account?.state === "signed-in" && account.method === "claude.ai";

/* ---------- Claude Code ---------- */

/**
 * `claude auth status` prints JSON with an `authMethod` of none or one of the methods above.
 * `loginExpiresAt` is there from version 2.1.318 and can be null. Other fields are ignored.
 */
const AuthStatusSchema = z.object({ authMethod: z.string(), loginExpiresAt: z.unknown().optional() });

function parseJson<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type Run = DetectDeps["run"];

/** Sends no prompt. */
function askClaudeStatus(run: Run, claude: ToolStart, signal?: AbortSignal): Promise<RunResult> {
  return run(claude.command, {
    args: ["auth", "status"],
    timeoutMs: 20_000,
    maxOutputBytes: SMALL_OUTPUT,
    ...(claude.env ? { env: claude.env } : {}),
    ...(signal ? { signal } : {}),
  });
}

interface ClaudeOutcome {
  readonly checks: readonly [EngineCheck, EngineCheck];
  readonly account: ClaudeAccount;
}

async function claudeChecks(deps: DetectDeps): Promise<ClaudeOutcome> {
  const installedLabel = "Claude Code is installed";
  const loginLabel = "Claude Code uses your Claude plan";
  let start: ClaudeStart | null;
  try {
    start = await deps.claudeStart();
  } catch (err) {
    const why = err instanceof Error ? err.message : "Claude could not be prepared.";
    return {
      checks: [
        check("claude-installed", installedLabel, true, "ok", "Found."),
        check("claude-login", loginLabel, true, "fail", why, "Make sure the disk is not full and the data folder is not read-only. Then press Check again."),
      ],
      account: { state: "unknown", why: "no-folder" },
    };
  }
  if (start === null) {
    const fix =
      deps.platform === "win32"
        ? `In AI Engines, install Claude Code from the Claude card, or as ${CLAUDE_SETUP_URL} shows. A copy installed with npm can't be used.`
        : `In AI Engines, open the official page from the Claude card, or go to ${CLAUDE_SETUP_URL}.`;
    return {
      checks: [
        missing("claude-installed", installedLabel, true, "fail", "claude was not found on this computer.", fix),
        check("claude-login", loginLabel, true, "fail", "Skipped because Claude Code is not installed."),
      ],
      account: { state: "not-installed" },
    };
  }

  const installed = check("claude-installed", installedLabel, true, "ok", `Found at ${start.command}`);
  const signInFix = "In AI Engines, press Sign in to Claude Code.";
  const login = (account: ClaudeAccount, status: EngineCheck["status"], detail: string, fix: string | null = null): ClaudeOutcome => ({
    checks: [installed, check("claude-login", loginLabel, true, status, detail, fix)],
    account,
  });

  // Without an answer it could be any account, also one that is billed. So Claude gets no work then.
  let res: RunResult;
  try {
    res = await askClaudeStatus(deps.run, start);
  } catch {
    return login({ state: "unknown", why: "not-started" }, "fail", "Could not check whether Claude Code is signed in.", "Press Check again. If this stays, install Claude Code again.");
  }
  if (res.timedOut) return login({ state: "unknown", why: "timed-out" }, "fail", "Claude Code took too long to answer.", "Press Check again.");

  const answer = parseJson(AuthStatusSchema, res.stdout);
  if (answer === null) {
    return login({ state: "unknown", why: "unreadable" }, "fail", "Could not read the login status from Claude Code.", "Update Claude Code, then check again.");
  }
  if (answer.authMethod === "none") return login({ state: "not-signed-in" }, "fail", "Claude Code is not signed in.", signInFix);
  const method = ClaudeMethodSchema.parse(answer.authMethod);
  const account: ClaudeAccount = { state: "signed-in", method, endsAt: readTime(answer.loginExpiresAt) };
  if (method === "claude.ai") return login(account, "ok", "Signed in with your Claude plan.");
  return login(
    account,
    "fail",
    `Claude Code is signed in ${method === "other" ? "in a way this app doesn't know" : `with "${method}"`}, which is not your Claude plan.`,
    "See the Claude card in AI Engines for what to change.",
  );
}

function extraUsageCheck(extra: ExtraUsage): EngineCheck {
  const label = "Claude usage credits are off";
  switch (extra) {
    case "off":
      return check("claude-extra-usage", label, true, "ok", "Claude reports that usage credits (also called extra usage) are off, so work only uses your plan.");
    case "on":
      return check("claude-extra-usage", label, true, "fail", `${EXTRA_USAGE_ON.problem} Claude stays off until they are off.`, EXTRA_USAGE_ON.fix);
    case "unknown":
      return check("claude-extra-usage", label, true, "warn", EXTRA_USAGE_UNKNOWN.problem, EXTRA_USAGE_UNKNOWN.fix);
  }
}

/** The report with what Claude said about usage credits. Without an answer there is nothing to add. */
function withExtraUsage(report: EngineReport, account: ClaudeAccount, extra: ExtraUsage | null): EngineReport {
  if (extra === null || !onClaudePlan(account)) return report;
  const added = extraUsageCheck(extra);
  const allowed = added.status !== "fail";
  return {
    ...report,
    ready: report.ready && allowed,
    engines: { ...report.engines, "claude-cli": report.engines["claude-cli"] && allowed },
    checks: report.checks.flatMap((c) => (c.id === "claude-login" ? [c, added] : [c])),
  };
}

/* ---------- Antigravity CLI (experimental) ---------- */

/** Fields of `agy -p --output-format json` that the check reads. */
const AgyResultSchema = z.object({
  status: z.string().optional(),
  response: z.string().nullable().optional(),
  error: z.unknown().optional(),
});

interface AgyOutcome {
  readonly check: EngineCheck;
  readonly signIn: "not-installed" | "not-signed-in" | "signed-in" | "unknown" | "not-asked";
  /** True when this run sent a test prompt, so the result is worth keeping. */
  readonly tested: boolean;
}

/** The login status command of agy exits 0 when signed in, 1 otherwise. It sends no prompt. Null: it did not say. */
async function agySignedIn(run: Run, exe: string, signal?: AbortSignal): Promise<boolean | null> {
  try {
    const { exitCode } = await run(exe, { args: ["login", "--status"], timeoutMs: 20_000, maxOutputBytes: SMALL_OUTPUT, ...(signal ? { signal } : {}) });
    return exitCode === 0 ? true : exitCode === 1 ? false : null;
  } catch {
    return null;
  }
}

/** True only when the tool itself says that nobody is signed in. For a call that failed in words the app doesn't know. */
export async function saysSignedOut(run: Run, engine: EngineId, tool: ToolStart, signal?: AbortSignal): Promise<boolean> {
  if (engine === "antigravity-cli") return (await agySignedIn(run, tool.command, signal)) === false;
  try {
    return parseJson(AuthStatusSchema, (await askClaudeStatus(run, tool, signal)).stdout)?.authMethod === "none";
  } catch {
    return false; // It could not be started, so it said nothing.
  }
}

/** `billing` is what the settings said just before: no prompt goes out unless it is `off`. */
async function antigravityCheck(deps: DetectDeps, opts: DetectOptions, billing: AgyBilling): Promise<AgyOutcome> {
  const label = "Antigravity CLI (Gemini, experimental)";
  const signInFix = "If Gemini is not signed in, press Sign in to Antigravity in AI Engines. Then press Test Gemini.";
  const result = (status: EngineCheck["status"], detail: string, fix: string | null = null): AgyOutcome => ({
    check: check("antigravity", label, false, status, detail, fix),
    signIn: "not-asked",
    tested: true,
  });
  const untested = (signIn: AgyOutcome["signIn"], status: EngineCheck["status"], detail: string, fix: string | null = null): AgyOutcome => ({
    check: check("antigravity", label, false, status, detail, fix),
    signIn,
    tested: false,
  });

  const exe = await deps.findExecutable("agy");
  if (exe === null) {
    const outcome = untested(
      "not-installed",
      "warn",
      "agy was not found on this computer, so Gemini can't take work. Claude does all AI work.",
      "Optional. In AI Engines, install Antigravity from the Gemini card, then press Sign in to Antigravity.",
    );
    return { ...outcome, check: { ...outcome.check, missing: true } };
  }
  const signedOut = untested("not-signed-in", "warn", "Antigravity CLI is installed but not signed in.", "In AI Engines, press Sign in to Antigravity.");
  const mayPrompt = billing.state === "off";
  if (!opts.deep || !mayPrompt) {
    // Asked even after a test prompt worked: the sign-in can be lost since then.
    const signedIn = await agySignedIn(deps.run, exe);
    if (signedIn === false) return signedOut;
    if (opts.deep) {
      return untested(
        signedIn === true ? "signed-in" : "unknown",
        "warn",
        "No test prompt was sent, because it could be billed outside your Google AI plan.",
        "Follow the step under paid AI credits, then press Test Gemini.",
      );
    }
    if (opts.previousAntigravity) return { check: opts.previousAntigravity, signIn: signedIn === true ? "signed-in" : "unknown", tested: true };
    if (signedIn === true) {
      return untested("signed-in", "ok", "Signed in. Gemini takes video work; its first real call is the test, and Claude takes over if it fails.");
    }
    return untested("unknown", "warn", `Found at ${exe}. Not tested yet.`, "Press Test Gemini to send one short test prompt.");
  }

  /** A prompt also fails when nobody is signed in. Then that is what to say, not that a test failed. */
  const failed = async (detail: string, fix: string): Promise<AgyOutcome> => ((await agySignedIn(deps.run, exe)) === false ? signedOut : result("warn", detail, fix));

  let res: RunResult;
  try {
    res = await deps.run(exe, {
      // --no-server: run standalone. Without it agy attaches to the Antigravity app's
      // background server when one is running, which hangs when no terminal is attached.
      args: AGY_PROMPT_ARGS("Reply with only the word OK."),
      timeoutMs: 90_000,
      maxOutputBytes: 256 * 1024,
      stdin: "",
    });
  } catch {
    return result("warn", "agy could not be started.", signInFix);
  }
  if (res.timedOut) {
    return failed(
      "The test prompt timed out after 90 seconds.",
      "Check that agy works in a terminal, update Antigravity CLI if needed, then press Test Gemini.",
    );
  }
  if (res.stdout.trim().length === 0) {
    return failed(
      `The test prompt returned no output. This is a known Antigravity CLI bug when it runs from another program (${AGY_ISSUE_URL}).`,
      "Update Antigravity CLI, then press Check again. Claude does all AI work until it passes.",
    );
  }
  const parsed = parseJson(AgyResultSchema, res.stdout);
  const ok =
    res.exitCode === 0 &&
    parsed !== null &&
    (parsed.error === undefined || parsed.error === null) &&
    /\bok\b/i.test(parsed.response ?? "");
  return ok ? result("ok", "Signed in; a test prompt worked.") : failed("The test prompt did not succeed.", signInFix);
}

/* ---------- Antigravity billing ---------- */

function agyCreditsCheck(installed: boolean, billing: AgyBilling): EngineCheck {
  const label = "Antigravity paid AI credits are off";
  if (!installed) return check("agy-credits", label, false, "warn", "Skipped because Antigravity CLI is not installed.");
  switch (billing.state) {
    case "off":
      return check("agy-credits", label, false, "ok", "Use AI Credits is off, so Gemini only uses your Google AI plan quota.");
    case "on":
    case "wrong-account":
      return check("agy-credits", label, false, "fail", `${billing.reason} Gemini stays off until this is changed.`, billing.fix);
    case "unknown":
      return check("agy-credits", label, false, "warn", `${billing.reason} Gemini stays off until this is confirmed.`, billing.fix);
  }
}

function geminiAccount(signIn: AgyOutcome["signIn"], billing: AgyBilling): GeminiAccount | null {
  if (signIn === "not-asked") return null;
  return signIn === "signed-in" ? { state: signIn, billing } : { state: signIn };
}

/* ---------- Report ---------- */

export interface DetectResult {
  readonly report: EngineReport;
  /** The Antigravity check, when it reflects a real test prompt (now or earlier). */
  readonly antigravityTest: EngineCheck | null;
  readonly accounts: Accounts;
}

export async function detectEnginesDetailed(deps: DetectDeps, opts: DetectOptions): Promise<DetectResult> {
  const now = deps.now ?? (() => new Date());
  const askGemini = async (): Promise<{ agy: AgyOutcome; billing: AgyBilling }> => {
    const billing = await readAgyBilling(deps.readTextFile, deps.homeDir, deps.platform);
    return { agy: await antigravityCheck(deps, opts, billing), billing };
  };
  const [claude, ffmpeg, ffprobe, { agy, billing }] = await Promise.all([
    claudeChecks(deps),
    toolCheck(deps, "ffmpeg"),
    toolCheck(deps, "ffprobe"),
    askGemini(),
  ]);
  const antigravity = agy.check;
  const credits = agyCreditsCheck(agy.signIn !== "not-installed", billing);
  const apiKeys = apiKeyCheck(deps.env);
  const checks = [apiKeys, ...claude.checks, antigravity, credits, ffmpeg, ffprobe];
  const keysOk = apiKeys.status !== "fail";
  const geminiReady = keysOk && antigravity.status === "ok" && credits.status === "ok";
  const report: EngineReport = {
    checkedAt: now().toISOString(),
    ready: checks.every((c) => !c.required || c.status !== "fail"),
    engines: {
      "claude-cli": keysOk && claude.checks.every((c) => c.status !== "fail"),
      "antigravity-cli": geminiReady,
    },
    transcription: geminiReady,
    checks,
  };
  return {
    report,
    antigravityTest: agy.tested ? antigravity : null,
    accounts: { "claude-cli": claude.account, "antigravity-cli": geminiAccount(agy.signIn, billing) },
  };
}

export async function detectEngines(deps: DetectDeps, opts: DetectOptions): Promise<EngineReport> {
  return (await detectEnginesDetailed(deps, opts)).report;
}

export interface EngineMonitor {
  readonly latest: () => EngineReport | null;
  readonly run: (opts: { deep: boolean }) => Promise<EngineReport>;
}

export interface CheckRequest {
  readonly deep: boolean;
  /**
   * The account that was just signed in or out. A run that is already going may have asked
   * too early, so another one is queued. For Gemini, a test prompt that was sent with the
   * account before is forgotten.
   */
  readonly changed?: EngineId;
}

export interface AccountMonitor extends EngineMonitor {
  readonly run: (opts: CheckRequest) => Promise<EngineReport>;
  /** What the tools last said about their sign-ins. Null before the first check. */
  readonly accounts: () => Accounts | null;
}

/** True when the account is used through its own plan and no API key is set. Only then may it be asked about its plan. */
export function usesOwnPlan(monitor: Pick<AccountMonitor, "latest" | "accounts">, engine: EngineId): boolean {
  if (monitor.latest()?.checks.find((c) => c.id === "api-keys-env")?.status === "fail") return false;
  const accounts = monitor.accounts();
  if (engine === "claude-cli") return onClaudePlan(accounts?.[engine]);
  const gemini = accounts?.[engine];
  return gemini?.state === "signed-in" && gemini.billing.state === "off";
}

/**
 * Runs checks one at a time. A caller who asks while a run is going gets that run's
 * result, unless it can't answer them: they asked for a deep run and it is quick, or an
 * account was changed since. Then another run is queued after it. Runs never overlap, so
 * `latest` is always the newest. It also has what Claude said about usage credits since then.
 */
export function createEngineMonitor(
  deps: MonitorDeps,
  onReport: (report: EngineReport, accounts: Accounts, changed: EngineId | undefined) => void = () => undefined,
): AccountMonitor {
  /** What the last run found, without usage credits. */
  let last: EngineReport | null = null;
  /** The same with them. Made once per answer, because the pipeline tells reports apart by object. */
  let shown: { readonly from: EngineReport; readonly extra: ExtraUsage | null; readonly report: EngineReport } | null = null;
  let accounts: Accounts | null = null;
  let lastAgyTest: EngineCheck | null = null;
  let inflight: { deep: boolean; promise: Promise<EngineReport> } | null = null;

  const withUsage = (from: EngineReport, claude: ClaudeAccount): EngineReport => {
    const extra = deps.extraUsage();
    if (shown?.from !== from || shown.extra !== extra) shown = { from, extra, report: withExtraUsage(from, claude, extra) };
    return shown.report;
  };

  const runOnce = async (deep: boolean, changed: EngineId | undefined): Promise<EngineReport> => {
    if (changed === "antigravity-cli") lastAgyTest = null;
    const { report: base, antigravityTest, accounts: found } = await detectEnginesDetailed(deps, { deep, previousAntigravity: lastAgyTest });
    const known: Accounts = { ...found, "antigravity-cli": found["antigravity-cli"] ?? accounts?.["antigravity-cli"] ?? null };
    accounts = known;
    // A missing or signed-out agy clears the remembered test, so a new one is not judged by it.
    lastAgyTest = antigravityTest;
    last = base;
    const report = withUsage(base, known["claude-cli"]);
    onReport(report, known, changed);
    return report;
  };

  return {
    latest: () => (last === null || accounts === null ? null : withUsage(last, accounts["claude-cli"])),
    accounts: () => accounts,
    run: ({ deep, changed }) => {
      if (inflight !== null && changed === undefined && (inflight.deep || !deep)) return inflight.promise;
      const before = inflight?.promise.catch(() => undefined) ?? Promise.resolve(undefined);
      const promise: Promise<EngineReport> = before
        .then(() => runOnce(deep, changed))
        .finally(() => {
          if (inflight?.promise === promise) inflight = null;
        });
      inflight = { deep, promise };
      return promise;
    },
  };
}
