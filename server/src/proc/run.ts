import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import path from "node:path";
import { BLOCKED_API_KEY_VARS } from "@powsy/shared";

/** Environment variables that must never reach a child process: API keys that would bypass the subscriptions. */
const BLOCKED_ENV_KEYS: ReadonlySet<string> = new Set(BLOCKED_API_KEY_VARS);

/**
 * Copy of `base` without blocked keys. Windows treats env names case-insensitively,
 * so the comparison is done on upper-cased names on every platform.
 */
export function childEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (BLOCKED_ENV_KEYS.has(key.toUpperCase())) continue;
    out[key] = value;
  }
  return out;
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

/**
 * Finds `name` on PATH and returns its absolute path, or null.
 * On Windows only real executables (.exe, .com) are accepted, because the app never
 * runs a shell, and .cmd/.bat shims need one.
 */
export async function findExecutable(name: string, deps: FindExecutableDeps): Promise<string | null> {
  const isExecutable = deps.isExecutable ?? defaultIsExecutable;
  const pathMod = deps.platform === "win32" ? path.win32 : path.posix;
  const delimiter = deps.platform === "win32" ? ";" : ":";
  const dirs = (readEnv(deps.env, "PATH") ?? "")
    .split(delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter((d) => d.length > 0);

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

export interface RunOptions {
  readonly args: readonly string[];
  readonly timeoutMs: number;
  readonly cwd?: string;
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

/**
 * Runs a program with an argument array: no shell, no string commands, so file names
 * and AI output can never be interpreted as shell syntax. The child is killed on
 * timeout or abort, and every listener and timer is cleaned up before resolving.
 */
export function runProcess(command: string, options: RunOptions): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ProcessStartError(command, "ABORT_ERR", options.signal.reason));
      return;
    }

    const max = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    const stdout = new CappedBuffer(max);
    const stderr = new CappedBuffer(max);
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const child = spawn(command, [...options.args], {
      cwd: options.cwd,
      env: childEnv(process.env),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const kill = (): void => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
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
