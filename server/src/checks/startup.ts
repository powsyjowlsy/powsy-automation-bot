import { z } from "zod";
import { readEnv, type RunOptions, type RunResult } from "../proc/run.js";

export type CheckStatus = "ok" | "warn" | "fail";
export type CheckId = "api-key-env" | "claude-installed" | "claude-login" | "ffmpeg" | "ffprobe";

export interface CheckResult {
  readonly id: CheckId;
  readonly label: string;
  readonly status: CheckStatus;
  readonly detail: string;
  readonly fix: string | null;
}

export interface StatusReport {
  readonly checkedAt: string;
  /** True when no check failed. Claude jobs must not start otherwise. */
  readonly ready: boolean;
  readonly checks: readonly CheckResult[];
}

export interface CheckDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly now?: () => Date;
}

const CLAUDE_SETUP_URL = "https://code.claude.com/docs/en/setup";

/**
 * Shape of `claude auth status` JSON that the app relies on. The CLI reference says
 * the JSON has an `authMethod` of none, claude.ai, oauth_token, api_key,
 * api_key_helper or third_party. Other fields are ignored and never logged.
 */
const AuthStatusSchema = z.object({ authMethod: z.string() });

function parseAuthMethod(stdout: string): string | null {
  try {
    const parsed = AuthStatusSchema.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data.authMethod : null;
  } catch {
    return null;
  }
}

function apiKeyCheck(env: NodeJS.ProcessEnv): CheckResult {
  const value = readEnv(env, "ANTHROPIC_API_KEY");
  const isSet = value !== undefined && value.trim().length > 0;
  return isSet
    ? {
        id: "api-key-env",
        label: "No API key in the environment",
        status: "fail",
        detail:
          "ANTHROPIC_API_KEY is set. Claude Code would bill API usage instead of your Pro plan if it saw it.",
        fix: "Remove ANTHROPIC_API_KEY from your environment variables, then restart the app.",
      }
    : {
        id: "api-key-env",
        label: "No API key in the environment",
        status: "ok",
        detail: "ANTHROPIC_API_KEY is not set, so Claude work uses your Pro plan.",
        fix: null,
      };
}

function ffmpegFix(platform: NodeJS.Platform): string {
  return platform === "darwin"
    ? "Install FFmpeg with Homebrew (brew install ffmpeg), then restart the app."
    : platform === "win32"
      ? "Install an FFmpeg build for Windows (see ffmpeg.org/download.html), add its bin folder to PATH, then restart the app."
      : "Install FFmpeg with your package manager, then restart the app.";
}

async function toolCheck(
  deps: CheckDeps,
  id: "ffmpeg" | "ffprobe",
): Promise<CheckResult> {
  const label = id === "ffmpeg" ? "FFmpeg is installed" : "ffprobe is installed";
  const exe = await deps.findExecutable(id);
  if (exe === null) {
    return { id, label, status: "fail", detail: `${id} was not found on PATH.`, fix: ffmpegFix(deps.platform) };
  }
  try {
    const res = await deps.run(exe, { args: ["-version"], timeoutMs: 10_000, maxOutputBytes: 64 * 1024 });
    const firstLine = res.stdout.split(/\r?\n/, 1)[0]?.trim() ?? "";
    if (res.exitCode === 0 && firstLine.length > 0) {
      return { id, label, status: "ok", detail: firstLine.slice(0, 120), fix: null };
    }
    return { id, label, status: "fail", detail: `${id} -version did not succeed.`, fix: ffmpegFix(deps.platform) };
  } catch {
    return { id, label, status: "fail", detail: `${id} could not be started.`, fix: ffmpegFix(deps.platform) };
  }
}

async function claudeChecks(deps: CheckDeps): Promise<readonly [CheckResult, CheckResult]> {
  const exe = await deps.findExecutable("claude");
  if (exe === null) {
    const fix =
      deps.platform === "win32"
        ? `Install Claude Code with the native Windows installer (${CLAUDE_SETUP_URL}). The npm .cmd shim is not supported.`
        : `Install Claude Code with the native installer (${CLAUDE_SETUP_URL}).`;
    return [
      { id: "claude-installed", label: "Claude Code is installed", status: "fail", detail: "claude was not found on PATH.", fix },
      {
        id: "claude-login",
        label: "Claude Code uses your Pro login",
        status: "fail",
        detail: "Skipped because Claude Code is not installed.",
        fix: null,
      },
    ];
  }

  const installed: CheckResult = {
    id: "claude-installed",
    label: "Claude Code is installed",
    status: "ok",
    detail: `Found at ${exe}`,
    fix: null,
  };
  const loginLabel = "Claude Code uses your Pro login";
  const signInFix = "Open a terminal, run claude, and sign in with your Claude Pro account. Then check again.";

  let res: RunResult;
  try {
    res = await deps.run(exe, { args: ["auth", "status"], timeoutMs: 20_000, maxOutputBytes: 64 * 1024 });
  } catch {
    return [installed, { id: "claude-login", label: loginLabel, status: "warn", detail: "Could not run claude auth status.", fix: signInFix }];
  }
  if (res.timedOut) {
    return [installed, { id: "claude-login", label: loginLabel, status: "warn", detail: "claude auth status timed out.", fix: null }];
  }

  const authMethod = parseAuthMethod(res.stdout);

  if (authMethod === "claude.ai") {
    return [installed, { id: "claude-login", label: loginLabel, status: "ok", detail: "Signed in with a Claude subscription.", fix: null }];
  }
  if (authMethod === "none" || (authMethod === null && res.exitCode === 1)) {
    return [installed, { id: "claude-login", label: loginLabel, status: "fail", detail: "Claude Code is not signed in.", fix: signInFix }];
  }
  if (authMethod === null) {
    return [installed, { id: "claude-login", label: loginLabel, status: "warn", detail: "Could not read the login status from Claude Code.", fix: "Update Claude Code, then check again." }];
  }
  return [
    installed,
    {
      id: "claude-login",
      label: loginLabel,
      status: "fail",
      detail: `Claude Code is signed in with "${authMethod}", which is not your Pro subscription.`,
      fix: "Run claude auth logout in a terminal, then sign in again with your Claude Pro account.",
    },
  ];
}

export async function runStartupChecks(deps: CheckDeps): Promise<StatusReport> {
  const now = deps.now ?? (() => new Date());
  const [claude, ffmpeg, ffprobe] = await Promise.all([
    claudeChecks(deps),
    toolCheck(deps, "ffmpeg"),
    toolCheck(deps, "ffprobe"),
  ]);
  const checks: CheckResult[] = [apiKeyCheck(deps.env), ...claude, ffmpeg, ffprobe];
  return {
    checkedAt: now().toISOString(),
    ready: checks.every((c) => c.status !== "fail"),
    checks,
  };
}

/** Shares one in-flight run between callers, so repeated clicks never start parallel checks. */
export function createCheckRunner(
  deps: CheckDeps,
  onReport: (report: StatusReport) => void = () => undefined,
): {
  latest: () => StatusReport | null;
  run: () => Promise<StatusReport>;
} {
  let last: StatusReport | null = null;
  let inflight: Promise<StatusReport> | null = null;
  return {
    latest: () => last,
    run: () => {
      inflight ??= runStartupChecks(deps)
        .then((report) => {
          last = report;
          onReport(report);
          return report;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
  };
}
