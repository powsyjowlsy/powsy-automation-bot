import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import path from "node:path";
import { BLOCKED_API_KEY_VARS } from "@powsy/shared";

/**
 * Variables that must never reach a child process, because each one can move AI work
 * from the user's plans to something that is billed, or to another server.
 */
const REMOVED_VARS: ReadonlySet<string> = new Set([
  ...BLOCKED_API_KEY_VARS,
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_PROFILE",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "AGY_ADC_AUTH",
  // Points at the user's normal Claude folder, which the app never uses.
  "CLAUDE_CONFIG_DIR",
]);
/** Claude Code has one of these per cloud provider, and adds new ones. */
const REMOVED_PREFIX = "CLAUDE_CODE_USE_";
/** The same list as shell patterns, for a window that doesn't get its variables from the app. */
export const REMOVED_VAR_PATTERNS: readonly string[] = [...REMOVED_VARS, `${REMOVED_PREFIX}*`];

declare const cleaned: unique symbol;
/** Variables that went through `childEnv`. Nothing else can be given to a child process. */
export type ChildEnv = NodeJS.ProcessEnv & { readonly [cleaned]: true };

/**
 * Copy of `base` without the variables above. Windows treats env names case-insensitively,
 * so the comparison is done on upper-cased names on every platform. `claudeFolder` is
 * where a Claude process keeps its sign-in; only `createClaudeStarter` passes it.
 */
export function childEnv(base: NodeJS.ProcessEnv, claudeFolder?: string): ChildEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const name = key.toUpperCase();
    if (REMOVED_VARS.has(name) || name.startsWith(REMOVED_PREFIX)) continue;
    out[key] = value;
  }
  if (claudeFolder !== undefined) out["CLAUDE_CONFIG_DIR"] = claudeFolder;
  return out as ChildEnv;
}

/** Reads an env var by name, case-insensitively (needed for `Path` on Windows). */
export function readEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const wanted = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === wanted && value !== undefined) return value;
  }
  return undefined;
}

export interface FindExecutableDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly isExecutable?: (file: string) => Promise<boolean>;
}

async function defaultIsExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The folders in a PATH-style list. */
export function splitPath(list: string, platform: NodeJS.Platform): string[] {
  return list
    .split(platform === "win32" ? ";" : ":")
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter((d) => d.length > 0);
}

/**
 * Finds `name` in `dirs`, in that order, and returns its full path, or null.
 * On Windows only real executables (.exe, .com) are accepted, because the app never
 * runs a shell, and .cmd/.bat shims need one.
 */
export async function findInFolders(name: string, dirs: readonly string[], deps: Omit<FindExecutableDeps, "env">): Promise<string | null> {
  const isExecutable = deps.isExecutable ?? defaultIsExecutable;
  const pathMod = deps.platform === "win32" ? path.win32 : path.posix;
  const candidates =
    deps.platform === "win32"
      ? /\.(exe|com)$/i.test(name)
        ? [name]
        : [`${name}.exe`, `${name}.com`]
      : [name];

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const full = pathMod.join(dir, candidate);
      if (await isExecutable(full)) return full;
    }
  }
  return null;
}

/** Finds `name` on PATH and returns its absolute path, or null. */
export function findExecutable(name: string, deps: FindExecutableDeps): Promise<string | null> {
  return findInFolders(name, splitPath(readEnv(deps.env, "PATH") ?? "", deps.platform), deps);
}

export interface RunOptions {
  readonly args: readonly string[];
  readonly timeoutMs: number;
  readonly cwd?: string;
  /** Variables for the child. Left out, it gets the app's own, cleaned. Claude needs the ones from its starter. */
  readonly env?: ChildEnv;
  readonly signal?: AbortSignal;
  /** Text written to stdin. stdin is always closed so the child never waits on it. */
  readonly stdin?: string;
  /** Per-stream cap. Output past the cap is dropped and `truncated` is set. */
  readonly maxOutputBytes?: number;
}

export interface RunResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly truncated: boolean;
}

export class ProcessStartError extends Error {
  constructor(
    readonly command: string,
    readonly code: string | undefined,
    cause: unknown,
  ) {
    super(`Could not start ${path.basename(command)}${code ? ` (${code})` : ""}`, { cause });
    this.name = "ProcessStartError";
  }
}

const DEFAULT_MAX_OUTPUT = 4 * 1024 * 1024;
/** How long a stopped program's output may stay open. A helper it started can keep it open for good. */
const OUTPUT_GRACE_MS = 1000;

class CappedBuffer {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  constructor(private readonly max: number) {}
  push(chunk: Buffer): void {
    const room = this.max - this.size;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    const piece = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (piece.length < chunk.length) this.truncated = true;
    this.chunks.push(piece);
    this.size += piece.length;
  }
  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

const CLAUDE_PROGRAM = /^claude(\.(exe|com))?$/i;

export function isClaudeProgram(command: string): boolean {
  return CLAUDE_PROGRAM.test(path.basename(command));
}

/** Claude without the app's folder would use the sign-in of the user's other work. */
export function assertClaudeFolder(env: ChildEnv): void {
  if ((env["CLAUDE_CONFIG_DIR"] ?? "").length === 0) throw new Error("Claude can only be started with the app's own folder.");
}

/**
 * Runs a program with an argument array: no shell, no string commands, so file names
 * and AI output can never be interpreted as shell syntax. The child is killed on
 * timeout or abort, and every listener and timer is cleaned up before resolving.
 * What the child started itself is not killed, but it can't hold up the answer either.
 */
export function runProcess(command: string, options: RunOptions): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ProcessStartError(command, "ABORT_ERR", options.signal.reason));
      return;
    }
    const env = options.env ?? childEnv(process.env);
    // A throw in here rejects the promise.
    if (isClaudeProgram(command)) assertClaudeFolder(env);

    const max = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    const stdout = new CappedBuffer(max);
    const stderr = new CappedBuffer(max);
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const child = spawn(command, [...options.args], {
      cwd: options.cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let grace: NodeJS.Timeout | undefined;
    const kill = (): void => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      // "close" waits for the output too, so it is closed from this side.
      grace ??= setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, OUTPUT_GRACE_MS);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      kill();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = (): void => {
      clearTimeout(timer);
      clearTimeout(grace);
      options.signal?.removeEventListener("abort", onAbort);
    };

    child.stdout.on("data", (c: Buffer) => {
      stdout.push(c);
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr.push(c);
    });
    // A child that exits before reading stdin causes EPIPE; that is not our error.
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.stdin ?? "");

    child.once("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ProcessStartError(command, err.code, err));
    });

    child.once("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        signal,
        stdout: stdout.text(),
        stderr: stderr.text(),
        timedOut,
        aborted,
        truncated: stdout.truncated || stderr.truncated,
      });
    });
  });
}
