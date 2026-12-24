import { spawn } from "node:child_process";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertClaudeFolder, isClaudeProgram, readEnv, REMOVED_VAR_PATTERNS, runProcess, type ChildEnv, type RunOptions, type RunResult } from "./run.js";

/*
 * Opens the official tool's own sign-in in a window the user can see. The app only learns
 * the window's process id and when it is gone. It never reads what the window shows, and a
 * closed window does not mean the sign-in worked: ask the tool's status command afterwards.
 */

/** The only two commands a sign-in window can run. */
export const CLAUDE_SIGN_IN = ["auth", "login", "--claudeai"] as const;
export const GEMINI_SIGN_IN = ["login"] as const;
export type SignInArgs = typeof CLAUDE_SIGN_IN | typeof GEMINI_SIGN_IN;

/** `stop-failed`: the window was told to close, twice, and is still there. */
export type WindowEnd = "closed" | "cancelled" | "timed-out" | "stop-failed";

export interface SignInWindowOptions {
  /** Full path of the tool. */
  readonly tool: string;
  readonly args: SignInArgs;
  /** The tool's variables. Claude needs the ones from its starter. */
  readonly env: ChildEnv;
  readonly timeoutMs: number;
  /** Closes the window, the same as `cancel`. */
  readonly signal?: AbortSignal;
}

export interface SignInWindow {
  /** How it ended. Rejects with `SignInWindowError` when the window could not be opened. */
  readonly done: Promise<WindowEnd>;
  /** Closes the window; `done` tells when it is gone. Safe at any time, and more than once. */
  readonly cancel: () => void;
}

export class SignInWindowError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SignInWindowError";
  }
}

export interface LauncherEnd {
  /** Null when it was stopped or never started. */
  readonly code: number | null;
}

/** The hidden program that opens the window on Windows and waits until it closes. */
export interface Launcher {
  readonly pid: number | undefined;
  /** The first line it prints, null when it ends without one, or why it could not start. */
  readonly firstLine: Promise<string | Error | null>;
  readonly exited: Promise<LauncherEnd>;
  readonly stop: () => void;
}

interface Times {
  /** How long a stop waits for the process id. The slowest window took 3.8 s to open. */
  readonly idMs: number;
  /** How long a stop waits, each time, for the window to be gone. */
  readonly goneMs: number;
  readonly pollMs: number;
}

const TIMES: Times = { idMs: 15_000, goneMs: 3_000, pollMs: 100 };

export interface SignInWindowDeps {
  readonly platform: NodeJS.Platform;
  /** Where the Mac script is put for as long as the window is open. */
  readonly tempDir: string;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly startLauncher: (command: string, args: readonly string[], env: ChildEnv) => Launcher;
  readonly isRunning: (pid: number) => boolean;
  readonly sendSignal: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  readonly times?: Times;
}

/** One opened window. The two systems differ only in these three steps. */
interface OpenedWindow {
  /** Settles when the window is gone without `stop`. Rejects when it could not be opened. */
  readonly ended: Promise<"closed" | "stop-failed">;
  /** Closes the window. True when it is really gone. */
  readonly stop: () => Promise<boolean>;
  /** Lets go of everything that was only needed while the window was open. */
  readonly release: () => Promise<void>;
}

const cannotOpen = (cause?: unknown): SignInWindowError =>
  new SignInWindowError("The sign-in window could not be opened.", cause === undefined ? undefined : { cause });

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What `promise` gives, or "late". The timer never outlives the answer. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | "late"> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => {
      resolve("late");
    }, ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function goneWithin(isGone: () => boolean, times: Times): Promise<boolean> {
  for (let waited = 0; waited < times.goneMs; waited += times.pollMs) {
    if (isGone()) return true;
    await pause(times.pollMs);
  }
  return isGone();
}

/** A process id is a whole number and nothing else. */
export function toProcessId(text: string): number | null {
  const id = /^\d{1,10}$/.test(text) ? Number(text) : 0;
  return id > 0 ? id : null;
}

// Windows

/** PowerShell ends a single-quoted text at any of these, so each one is doubled. */
export const powershellQuote = (text: string): string => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

/** Where Windows keeps the programs that open a window. */
export function windowsPrograms(systemRoot: string): { readonly system32: string; readonly conhost: string; readonly powershell: string } {
  const system32 = path.win32.join(systemRoot, "System32");
  return {
    system32,
    conhost: path.win32.join(system32, "conhost.exe"),
    powershell: path.win32.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
  };
}

/**
 * Runs a command line inside its own console window, prints the window's process id, and
 * waits until the window closes. Asking for the handle keeps the id from being given to
 * another program for as long as this script runs. Without `folder` it starts in the app's.
 */
export function consoleWindowScript(conhost: string, commandLine: string, folder?: string): string {
  const where = folder === undefined ? "" : ` -WorkingDirectory ${powershellQuote(folder)}`;
  return (
    `$p = Start-Process -FilePath ${powershellQuote(conhost)} -ArgumentList ${powershellQuote(commandLine)}${where} -PassThru; ` +
    "$null = $p.Handle; [Console]::Out.WriteLine($p.Id); $p.WaitForExit()"
  );
}

export function windowsScript(conhost: string, tool: string, args: SignInArgs): string {
  if (tool.includes('"') || conhost.includes('"')) {
    throw new SignInWindowError("The tool can't be started, because its path has a double quote in it.");
  }
  return consoleWindowScript(conhost, `"${tool}" ${args.join(" ")}`);
}

/** Longer than any process id. A line that gets this long is not one. */
const MAX_LINE = 64;

/** Starts a hidden program and reads only its first line. Everything else it prints is dropped. */
export function startLauncher(command: string, args: readonly string[], env: ChildEnv): Launcher {
  const child = spawn(command, [...args], { env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const firstLine = new Promise<string | Error | null>((resolve) => {
    let text = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (text.length > MAX_LINE || text.includes("\n")) return;
      text += chunk;
      if (text.length > MAX_LINE || text.includes("\n")) resolve(text.split("\n", 1)[0]?.trim() ?? "");
    });
    child.on("error", resolve);
    child.once("close", () => {
      resolve(null);
    });
  });
  const exited = new Promise<LauncherEnd>((resolve) => {
    child.on("error", () => {
      if (child.pid === undefined) resolve({ code: null });
    });
    child.once("exit", (code) => {
      resolve({ code });
    });
  });
  return { pid: child.pid, firstLine, exited, stop: () => void child.kill() };
}

function openOnWindows({ tool, args, env }: SignInWindowOptions, deps: SignInWindowDeps, times: Times): OpenedWindow {
  const { system32, conhost, powershell } = windowsPrograms(readEnv(env, "SystemRoot") ?? "C:\\Windows");
  const script = windowsScript(conhost, tool, args);
  const launcher = deps.startLauncher(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], env);

  const id = launcher.firstLine.then((line) => (typeof line === "string" ? (toProcessId(line) ?? cannotOpen()) : cannotOpen(line ?? undefined)));
  // `closed`: the launcher ends with 0 only after the window has closed. From then on Windows
  // can give the window's id to another program, so the id must not be used any more.
  const seen = { closed: false, stopAsked: false };
  const exited = launcher.exited.then((end) => {
    seen.closed = end.code === 0;
    return end;
  });

  const stopTree = async (pid: number, isGone: () => boolean): Promise<boolean> => {
    for (let attempt = 0; attempt < 2 && !isGone(); attempt += 1) {
      try {
        await deps.run(path.win32.join(system32, "taskkill.exe"), { args: ["/PID", String(pid), "/T", "/F"], timeoutMs: 10_000 });
      } catch {
        // Nothing is lost here: the check below decides, whatever taskkill says.
      }
      if (await goneWithin(isGone, times)) return true;
    }
    return isGone();
  };
  const stopWindow = (pid: number): Promise<boolean> => stopTree(pid, () => seen.closed || !deps.isRunning(pid));

  return {
    ended: (async () => {
      const pid = await id;
      if (typeof pid !== "number") throw pid;
      const { code } = await exited;
      if (code === 0 || seen.stopAsked) return "closed";
      // Something else ended the launcher. Nobody would notice the window closing, so close it.
      return (await stopWindow(pid)) ? "closed" : "stop-failed";
    })(),
    stop: async () => {
      seen.stopAsked = true;
      const pid = await within(id, times.idMs);
      if (typeof pid === "number") return stopWindow(pid);
      const { pid: launcherPid } = launcher;
      if (pid !== "late" || launcherPid === undefined) return true; // No window was opened.
      // Still no answer. A window it is about to open is one of its own children.
      if (!(await stopTree(launcherPid, () => !deps.isRunning(launcherPid)))) return false;
      const last = await within(id, times.goneMs);
      return typeof last !== "number" || stopWindow(last);
    },
    release: async () => {
      launcher.stop();
      await within(exited, times.goneMs);
    },
  };
}

// Mac. Not yet tried on a real one.

/** One word for the shell, whatever is in it. */
export const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

export interface MacScriptParts {
  readonly tool: string;
  readonly args: SignInArgs;
  readonly claudeFolder: string | undefined;
  readonly idFile: string;
}

/**
 * The file Terminal runs. It keeps its process id when it becomes the tool. Terminal gives
 * it the user's own variables and not the app's, so it cleans them itself, and only then
 * sets the app's Claude folder. Without a place for the id it must not start: the app has
 * already given up on it.
 */
export function macScript({ tool, args, claudeFolder, idFile }: MacScriptParts): string {
  return [
    "#!/bin/bash",
    `echo "$$" > ${shellQuote(idFile)} || exit 1`,
    "shopt -s nocasematch",
    "for name in $(compgen -e); do",
    '  case "$name" in',
    `    ${REMOVED_VAR_PATTERNS.join("|")}) unset "$name" ;;`,
    "  esac",
    "done",
    ...(claudeFolder === undefined ? [] : [`export CLAUDE_CONFIG_DIR=${shellQuote(claudeFolder)}`]),
    `exec ${shellQuote(tool)} ${args.join(" ")}`,
    "",
  ].join("\n");
}

/** The id the script wrote, or null. The line end shows that the number is complete. */
async function readIdFile(folder: string): Promise<number | null> {
  try {
    const text = await readFile(path.join(folder, "pid"), "utf8");
    return text.endsWith("\n") ? toProcessId(text.slice(0, -1)) : null;
  } catch {
    return null; // Not written yet.
  }
}

function openOnMac({ tool, args, env }: SignInWindowOptions, deps: SignInWindowDeps, times: Times): OpenedWindow {
  const stopping = new AbortController();
  let folder: string | null = null;

  const openTerminal = async (): Promise<string> => {
    folder = await mkdtemp(path.join(deps.tempDir, "powsy-sign-in-")); // Only this user can open it.
    const file = path.join(folder, "sign-in.command");
    const script = macScript({ tool, args, claudeFolder: env["CLAUDE_CONFIG_DIR"], idFile: path.join(folder, "pid") });
    await writeFile(file, script, { mode: 0o700, flag: "wx" });
    const res = await deps.run("/usr/bin/open", { args: ["-a", "Terminal", file], timeoutMs: 20_000, signal: stopping.signal });
    // No exit code means `open` was cut short, and Terminal may still run the file.
    if (res.exitCode !== null && res.exitCode !== 0) throw new Error(`open ended with ${res.exitCode}`);
    return folder;
  };
  /** The tool's process id, null when stopped before it arrived, or why there is none. */
  const id = (async (): Promise<number | SignInWindowError | null> => {
    try {
      const place = await openTerminal();
      while (!stopping.signal.aborted) {
        const pid = await readIdFile(place);
        if (pid !== null) return pid;
        await pause(times.pollMs);
      }
      return null;
    } catch (err) {
      return cannotOpen(err);
    }
  })();

  /** Moves the script away, so Terminal can't start it any more. Gives the id if it already had. */
  const withdraw = async (): Promise<number | "never started" | "still there"> => {
    if (folder === null) return "never started";
    const moved = `${folder}-stopped`;
    try {
      await rename(folder, moved);
    } catch {
      return "still there";
    }
    folder = moved;
    const pid = await readIdFile(moved);
    if (pid !== null) return pid;
    await pause(times.pollMs); // It may have been writing the id at that moment.
    return (await readIdFile(moved)) ?? "never started";
  };

  return {
    ended: (async (): Promise<"closed"> => {
      const pid = await id;
      if (pid instanceof Error) throw pid;
      while (pid !== null && !stopping.signal.aborted && deps.isRunning(pid)) await pause(times.pollMs);
      return "closed";
    })(),
    stop: async () => {
      stopping.abort();
      const known = await id;
      const pid = typeof known === "number" ? known : await withdraw();
      if (typeof pid !== "number") return pid === "never started";
      const isGone = (): boolean => !deps.isRunning(pid);
      for (const signal of ["SIGTERM", "SIGKILL"] as const) {
        if (isGone()) return true;
        deps.sendSignal(pid, signal);
        if (await goneWithin(isGone, times)) return true;
      }
      return false;
    },
    release: async () => {
      stopping.abort();
      if (folder === null) return;
      try {
        await rm(folder, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // The script holds nothing private, and how the window ended matters more. The system clears its temp folder.
      }
    },
  };
}

// Both

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // Sends nothing, only asks.
    return true;
  } catch (err) {
    return !(err instanceof Error && "code" in err && err.code === "ESRCH");
  }
}

function sendSignal(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone, or not ours to stop. The check that follows tells which.
  }
}

export const signInWindowDeps: SignInWindowDeps = {
  platform: process.platform,
  tempDir: os.tmpdir(),
  run: runProcess,
  startLauncher,
  isRunning,
  sendSignal,
};

/**
 * Opens the window and gives back a handle at once, before the window is on screen. Throws
 * without starting anything when the system, the tool's path or the Claude folder is wrong.
 */
export function openSignInWindow(options: SignInWindowOptions, deps: SignInWindowDeps = signInWindowDeps): SignInWindow {
  if (options.args[0] === "auth" || isClaudeProgram(options.tool)) assertClaudeFolder(options.env);
  const open = deps.platform === "win32" ? openOnWindows : deps.platform === "darwin" ? openOnMac : null;
  if (open === null) throw new SignInWindowError("Signing in from the app works only on Windows and on a Mac.");
  const { signal } = options;
  if (signal?.aborted === true) return { done: Promise.resolve("cancelled"), cancel: () => undefined };

  const window = open(options, deps, deps.times ?? TIMES);
  // The first reason to stop wins; later ones change nothing.
  let askToStop: (reason: "cancelled" | "timed-out") => void = () => undefined;
  const stopAsked = new Promise<"cancelled" | "timed-out">((resolve) => {
    askToStop = resolve;
  });
  const cancel = (): void => {
    askToStop("cancelled");
  };
  const timer = setTimeout(() => {
    askToStop("timed-out");
  }, options.timeoutMs);
  signal?.addEventListener("abort", cancel, { once: true });

  const waitForEnd = async (): Promise<WindowEnd> => {
    try {
      const end = await Promise.race([window.ended, stopAsked]);
      if (end === "closed" || end === "stop-failed") return end;
      return (await window.stop()) ? end : "stop-failed";
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      await window.release();
    }
  };
  return { done: waitForEnd(), cancel };
}
