import {
  BLOCKED_API_KEY_VARS,
  type EngineCheck,
  type EngineCheckId,
  type EngineReport,
} from "@powsy/shared";
import { z } from "zod";
import { readEnv, type RunOptions, type RunResult } from "../proc/run.js";
import { readAgyBilling } from "./agyConfig.js";
import type { ClaudeStart, ClaudeStarter } from "./claudeStart.js";

/**
 * AI Engines preflight. Checks, without spending quota unless asked:
 * - no API key variables are set (they would switch a CLI to paid API billing)
 * - Claude Code is installed and signed in with a Claude subscription (required)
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

export interface DetectOptions {
  /** Send one short test prompt to Antigravity CLI. Uses a little Google AI Pro quota. */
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

/* ---------- API key variables ---------- */

function apiKeyCheck(env: NodeJS.ProcessEnv): EngineCheck {
  const label = "No API keys in the environment";
  const set = BLOCKED_API_KEY_VARS.filter((name) => (readEnv(env, name) ?? "").trim().length > 0);
  if (set.length === 0) {
    return check("api-keys-env", label, true, "ok", "No API key variables are set, so AI work uses your subscriptions.");
  }
  return check(
    "api-keys-env",
    label,
    true,
    "fail",
    `${set.join(" and ")} ${set.length === 1 ? "is" : "are"} set. A CLI that sees one bills API usage instead of your subscription.`,
    `Remove ${set.join(" and ")} from your environment variables, then restart the app.`,
  );
}

/* ---------- FFmpeg ---------- */

function ffmpegFix(platform: NodeJS.Platform): string {
  return platform === "darwin"
    ? "Install FFmpeg with Homebrew (brew install ffmpeg), then press Check again."
    : platform === "win32"
      ? "Install FFmpeg (winget install Gyan.FFmpeg), then press Check again."
      : "Install FFmpeg with your package manager, then press Check again.";
}

async function toolCheck(deps: DetectDeps, id: "ffmpeg" | "ffprobe"): Promise<EngineCheck> {
  const label = id === "ffmpeg" ? "FFmpeg is installed" : "ffprobe is installed";
  const fix = ffmpegFix(deps.platform);
  const exe = await deps.findExecutable(id);
  if (exe === null) return check(id, label, true, "fail", `${id} was not found on this computer.`, fix);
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

/* ---------- Claude Code ---------- */

/**
 * `claude auth status` prints JSON with an `authMethod` of none, claude.ai,
 * oauth_token, api_key, api_key_helper or third_party. Other fields are ignored.
 */
const AuthStatusSchema = z.object({ authMethod: z.string() });

function parseJson<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function claudeChecks(deps: DetectDeps): Promise<readonly [EngineCheck, EngineCheck]> {
  const installedLabel = "Claude Code is installed";
  const loginLabel = "Claude Code uses your Pro login";
  let start: ClaudeStart | null;
  try {
    start = await deps.claudeStart();
  } catch (err) {
    const why = err instanceof Error ? err.message : "Claude could not be prepared.";
    return [
      check("claude-installed", installedLabel, true, "ok", "Found."),
      check("claude-login", loginLabel, true, "fail", why, "Make sure the disk is not full and the data folder is not read-only. Then press Check again."),
    ];
  }
  if (start === null) {
    const fix =
      deps.platform === "win32"
        ? `Install Claude Code with the native Windows installer (${CLAUDE_SETUP_URL}). The npm .cmd shim is not supported.`
        : `Install Claude Code with the native installer (${CLAUDE_SETUP_URL}).`;
    return [
      check("claude-installed", installedLabel, true, "fail", "claude was not found on this computer.", fix),
      check("claude-login", loginLabel, true, "fail", "Skipped because Claude Code is not installed."),
    ];
  }

  const installed = check("claude-installed", installedLabel, true, "ok", `Found at ${start.command}`);
  const signInFix = "Open a terminal, run claude, and sign in with your Claude Pro account. Then check again.";
  const login = (status: EngineCheck["status"], detail: string, fix: string | null = null) =>
    check("claude-login", loginLabel, true, status, detail, fix);

  let res: RunResult;
  try {
    res = await deps.run(start.command, { args: ["auth", "status"], env: start.env, timeoutMs: 20_000, maxOutputBytes: SMALL_OUTPUT });
  } catch {
    return [installed, login("warn", "Could not run claude auth status.", signInFix)];
  }
  if (res.timedOut) return [installed, login("warn", "claude auth status timed out.")];

  const authMethod = parseJson(AuthStatusSchema, res.stdout)?.authMethod ?? null;
  if (authMethod === "claude.ai") return [installed, login("ok", "Signed in with a Claude subscription.")];
  if (authMethod === "none" || (authMethod === null && res.exitCode === 1)) {
    return [installed, login("fail", "Claude Code is not signed in.", signInFix)];
  }
  if (authMethod === null) {
    return [installed, login("warn", "Could not read the login status from Claude Code.", "Update Claude Code, then check again.")];
  }
  return [
    installed,
    login(
      "fail",
      `Claude Code is signed in with "${authMethod}", which is not your Pro subscription.`,
      "Run claude auth logout in a terminal, then sign in again with your Claude Pro account.",
    ),
  ];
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
  /** True when this run sent a test prompt, so the result is worth keeping. */
  readonly tested: boolean;
}

/** `agy login --status` exits 0 when signed in, 1 otherwise. It sends no prompt. Null: it did not say. */
async function agySignedIn(deps: DetectDeps, exe: string): Promise<boolean | null> {
  try {
    const { exitCode } = await deps.run(exe, { args: ["login", "--status"], timeoutMs: 20_000, maxOutputBytes: SMALL_OUTPUT });
    return exitCode === 0 ? true : exitCode === 1 ? false : null;
  } catch {
    return null;
  }
}

async function antigravityCheck(deps: DetectDeps, opts: DetectOptions): Promise<AgyOutcome> {
  const label = "Antigravity CLI (Gemini, experimental)";
  const signInFix = "Run agy login in a terminal and sign in with your Google AI Pro account. Then press Test Gemini.";
  const result = (status: EngineCheck["status"], detail: string, fix: string | null = null): AgyOutcome => ({
    check: check("antigravity", label, false, status, detail, fix),
    tested: true,
  });
  const untested = (status: EngineCheck["status"], detail: string, fix: string | null = null): AgyOutcome => ({
    check: check("antigravity", label, false, status, detail, fix),
    tested: false,
  });

  const exe = await deps.findExecutable("agy");
  if (exe === null) {
    return untested(
      "warn",
      "agy was not found on this computer, so Gemini can't take work. Claude does all AI work.",
      "Optional. Install Antigravity CLI from antigravity.google and sign in once.",
    );
  }
  if (!opts.deep) {
    // Asked even after a test prompt worked: the sign-in can be lost since then.
    const signedIn = await agySignedIn(deps, exe);
    if (signedIn === false) {
      return untested("warn", "Antigravity CLI is installed but not signed in.", "Run agy login in a terminal and sign in with your Google AI Pro account.");
    }
    if (opts.previousAntigravity) return { check: opts.previousAntigravity, tested: true };
    if (signedIn === true) {
      return untested("ok", "Signed in. Gemini takes video work; its first real call is the test, and Claude takes over if it fails.");
    }
    return untested("warn", `Found at ${exe}. Not tested yet.`, "Press Test Gemini to send one short test prompt.");
  }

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
    return result(
      "warn",
      "The test prompt timed out after 90 seconds.",
      "Check that agy works in a terminal, update Antigravity CLI if needed, then press Test Gemini.",
    );
  }
  if (res.stdout.trim().length === 0) {
    return result(
      "warn",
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
  return ok
    ? result("ok", "Signed in; a test prompt worked.")
    : result("warn", "The test prompt did not succeed.", signInFix);
}

/* ---------- Antigravity billing ---------- */

async function agyCreditsCheck(deps: DetectDeps): Promise<EngineCheck> {
  const label = "Antigravity paid AI credits are off";
  const exe = await deps.findExecutable("agy");
  if (exe === null) return check("agy-credits", label, false, "warn", "Skipped because Antigravity CLI is not installed.");
  const billing = await readAgyBilling(deps.readTextFile, deps.homeDir, deps.platform);
  switch (billing.state) {
    case "off":
      return check("agy-credits", label, false, "ok", "Use AI Credits is off, so Gemini only uses your Google AI Pro quota.");
    case "on":
    case "wrong-account":
      return check("agy-credits", label, false, "fail", `${billing.reason} Gemini stays off until this is changed.`, billing.fix);
    case "unknown":
      return check("agy-credits", label, false, "warn", `${billing.reason} Gemini stays off until this is confirmed.`, billing.fix);
  }
}

/* ---------- Report ---------- */

export interface DetectResult {
  readonly report: EngineReport;
  /** The Antigravity check, when it reflects a real test prompt (now or earlier). */
  readonly antigravityTest: EngineCheck | null;
}

export async function detectEnginesDetailed(deps: DetectDeps, opts: DetectOptions): Promise<DetectResult> {
  const now = deps.now ?? (() => new Date());
  const [claude, ffmpeg, ffprobe, agy, credits] = await Promise.all([
    claudeChecks(deps),
    toolCheck(deps, "ffmpeg"),
    toolCheck(deps, "ffprobe"),
    antigravityCheck(deps, opts),
    agyCreditsCheck(deps),
  ]);
  const antigravity = agy.check;
  const apiKeys = apiKeyCheck(deps.env);
  const checks = [apiKeys, ...claude, antigravity, credits, ffmpeg, ffprobe];
  const keysOk = apiKeys.status !== "fail";
  const geminiReady = keysOk && antigravity.status === "ok" && credits.status === "ok";
  const report: EngineReport = {
    checkedAt: now().toISOString(),
    ready: checks.every((c) => !c.required || c.status !== "fail"),
    engines: {
      "claude-cli": keysOk && claude.every((c) => c.status !== "fail"),
      "antigravity-cli": geminiReady,
    },
    transcription: geminiReady,
    checks,
  };
  return { report, antigravityTest: agy.tested ? antigravity : null };
}

export async function detectEngines(deps: DetectDeps, opts: DetectOptions): Promise<EngineReport> {
  return (await detectEnginesDetailed(deps, opts)).report;
}

export interface EngineMonitor {
  readonly latest: () => EngineReport | null;
  readonly run: (opts: { deep: boolean }) => Promise<EngineReport>;
}

/**
 * Runs checks one at a time. A caller who asks while a run is going gets that run's
 * result, unless they asked for a deep run and the current one is quick; then a deep
 * run is queued after it. Runs never overlap, so `latest` is always the newest.
 */
export function createEngineMonitor(
  deps: DetectDeps,
  onReport: (report: EngineReport) => void = () => undefined,
): EngineMonitor {
  let last: EngineReport | null = null;
  let lastAgyTest: EngineCheck | null = null;
  let inflight: { deep: boolean; promise: Promise<EngineReport> } | null = null;

  const runOnce = async (deep: boolean): Promise<EngineReport> => {
    const { report, antigravityTest } = await detectEnginesDetailed(deps, { deep, previousAntigravity: lastAgyTest });
    // A missing or signed-out agy clears the remembered test, so a new one is not judged by it.
    lastAgyTest = antigravityTest;
    last = report;
    onReport(report);
    return report;
  };

  return {
    latest: () => last,
    run: ({ deep }) => {
      if (inflight !== null && (inflight.deep || !deep)) return inflight.promise;
      const before = inflight?.promise.catch(() => undefined) ?? Promise.resolve(undefined);
      const promise: Promise<EngineReport> = before
        .then(() => runOnce(deep))
        .finally(() => {
          if (inflight?.promise === promise) inflight = null;
        });
      inflight = { deep, promise };
      return promise;
    },
  };
}
