import { getEventListeners } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { childEnv, type ChildEnv, type RunOptions, type RunResult } from "../src/proc/run.js";
import {
  CLAUDE_SIGN_IN,
  GEMINI_SIGN_IN,
  macScript,
  openSignInWindow,
  shellQuote,
  SignInWindowError,
  startLauncher,
  windowsScript,
  type LauncherEnd,
  type SignInArgs,
  type SignInWindowDeps,
  type SignInWindowOptions,
} from "../src/proc/signInWindow.js";
import { result } from "./harness.js";

const TOOL = "C:\\Users\\Mary O'Neil\\My Tools\\claude.exe";
const AGY = "C:\\Tools\\agy.exe";
const FOLDER = "C:\\Powsy\\data\\claude-signin";
const ENV = { SystemRoot: "C:\\Windows", Path: "C:\\Windows" };
const TASKKILL = "C:\\Windows\\System32\\taskkill.exe";
const LIMIT = 10 * 60_000;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Lets everything that is ready run, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("the sign-in commands", () => {
  it("are the two official ones, and no other list fits the type", () => {
    expect(CLAUDE_SIGN_IN).toEqual(["auth", "login", "--claudeai"]);
    expect(GEMINI_SIGN_IN).toEqual(["login"]);
    expectTypeOf<["auth", "login", "--claudeai"]>().toExtend<SignInArgs>();
    expectTypeOf<["login"]>().toExtend<SignInArgs>();
    expectTypeOf<["auth", "login", "--console"]>().not.toExtend<SignInArgs>();
    expectTypeOf<["login", "--email"]>().not.toExtend<SignInArgs>();
    expectTypeOf<string[]>().not.toExtend<SignInArgs>();
  });
});

describe("the Windows script", () => {
  const conhost = "C:\\Windows\\System32\\conhost.exe";
  const script = (tool: string, args: string): string =>
    `$p = Start-Process -FilePath 'C:\\Windows\\System32\\conhost.exe' -ArgumentList '"${tool}" ${args}' -PassThru; ` +
    "$null = $p.Handle; [Console]::Out.WriteLine($p.Id); $p.WaitForExit()";

  it("starts the tool in its own window and prints only the window's process id", () => {
    expect(windowsScript(conhost, AGY, GEMINI_SIGN_IN)).toBe(script("C:\\Tools\\agy.exe", "login"));
  });

  it("keeps a path with spaces and an apostrophe in one piece", () => {
    expect(windowsScript(conhost, TOOL, CLAUDE_SIGN_IN)).toBe(script("C:\\Users\\Mary O''Neil\\My Tools\\claude.exe", "auth login --claudeai"));
  });

  it("doubles the curly quotes that PowerShell also reads as quotes", () => {
    const tool = "C:\\a\u2018b\u2019c\u201ad\u201be\\agy.exe";
    expect(windowsScript(conhost, tool, GEMINI_SIGN_IN)).toBe(script("C:\\a\u2018\u2018b\u2019\u2019c\u201a\u201ad\u201b\u201be\\agy.exe", "login"));
  });

  it("refuses a path with a double quote", () => {
    expect(() => windowsScript(conhost, 'C:\\a" & calc "\\claude.exe', CLAUDE_SIGN_IN)).toThrow(SignInWindowError);
    expect(() => windowsScript('C:\\a"\\conhost.exe', TOOL, CLAUDE_SIGN_IN)).toThrow(SignInWindowError);
  });
});

/** A Windows computer made of plain values. The clock is fake too. */
class FakeWindows {
  readonly started: { command: string; args: readonly string[]; env: ChildEnv }[] = [];
  readonly runs: { command: string; args: readonly string[] }[] = [];
  readonly running = new Set<number>();
  readonly line = deferred<string | Error | null>();
  readonly exited = deferred<LauncherEnd>();
  launcherStops = 0;
  /** What taskkill does for the id it is given. */
  onKill: (pid: number) => void = (pid) => {
    this.running.delete(pid);
    if (pid === 4242) this.exited.resolve({ code: 0 });
  };

  readonly deps: SignInWindowDeps = {
    platform: "win32",
    tempDir: "C:\\not-used",
    startLauncher: (command, args, env) => {
      this.started.push({ command, args, env });
      this.running.add(77);
      return {
        pid: 77,
        firstLine: this.line.promise,
        exited: this.exited.promise,
        stop: () => {
          this.launcherStops += 1;
          this.running.delete(77);
          this.exited.resolve({ code: null });
        },
      };
    },
    run: (command: string, options: RunOptions): Promise<RunResult> => {
      this.runs.push({ command, args: options.args });
      try {
        this.onKill(Number(options.args[1]));
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
      return Promise.resolve(result({}));
    },
    isRunning: (pid) => this.running.has(pid),
    sendSignal: () => {
      throw new Error("Windows has no signals");
    },
  };

  /** The window opens and the launcher says so. */
  windowOpens(pid = 4242): void {
    this.running.add(pid);
    this.line.resolve(String(pid));
  }
  /** The sign-in ends, or the user closes the window. */
  windowCloses(pid = 4242): void {
    this.running.delete(pid);
    this.exited.resolve({ code: 0 });
  }
  open(options: Partial<SignInWindowOptions> = {}) {
    return openSignInWindow({ tool: TOOL, args: CLAUDE_SIGN_IN, env: childEnv(ENV, FOLDER), timeoutMs: LIMIT, ...options }, this.deps);
  }
}

const kill = (pid: number) => ({ command: TASKKILL, args: ["/PID", String(pid), "/T", "/F"] });

describe("the window on Windows", () => {
  let pc: FakeWindows;
  beforeEach(() => {
    vi.useFakeTimers();
    pc = new FakeWindows();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts one fixed program with the variables it was given", async () => {
    const env = childEnv(ENV, FOLDER);
    const window = pc.open({ env });
    expect(pc.started).toEqual([
      {
        command: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", windowsScript("C:\\Windows\\System32\\conhost.exe", TOOL, CLAUDE_SIGN_IN)],
        env,
      },
    ]);
    pc.windowOpens();
    pc.windowCloses();
    await window.done;
  });

  it("says closed when the window goes away by itself, and stops nothing", async () => {
    const controller = new AbortController();
    const window = pc.open({ signal: controller.signal });
    pc.windowOpens();
    await vi.advanceTimersByTimeAsync(87_000);
    pc.windowCloses();
    await expect(window.done).resolves.toBe("closed");
    expect(pc.runs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  });

  it("stops the window and everything it started on cancel", async () => {
    const controller = new AbortController();
    const window = pc.open({ signal: controller.signal });
    pc.windowOpens();
    await settle();
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(4242)]);
    expect(pc.running.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  });

  it("can be cancelled again, during the stop and after it", async () => {
    const window = pc.open();
    pc.windowOpens();
    window.cancel();
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    window.cancel();
    await vi.advanceTimersByTimeAsync(LIMIT);
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(4242)]);
  });

  it("waits for the process id when cancelled before it arrives", async () => {
    const window = pc.open();
    window.cancel();
    window.cancel();
    await vi.advanceTimersByTimeAsync(3_800);
    expect(pc.runs).toEqual([]);
    expect(pc.launcherStops).toBe(0);
    pc.windowOpens();
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(4242)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the launcher with all it started when the id never arrives", async () => {
    pc.onKill = (pid) => {
      pc.running.delete(pid);
      pc.exited.resolve({ code: 1 });
      pc.line.resolve(null);
    };
    const window = pc.open();
    window.cancel();
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(77)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("also stops a window whose id arrives while the launcher is being stopped", async () => {
    pc.onKill = (pid) => {
      pc.running.delete(pid);
      if (pc.runs.length === 1) pc.windowOpens();
    };
    const window = pc.open();
    window.cancel();
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(77), kill(4242)]);
    expect(pc.running.size).toBe(0);
  });

  it("is cancelled with nothing to stop when the window never opened", async () => {
    const window = pc.open();
    window.cancel();
    pc.line.resolve("");
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([]);
    expect(pc.launcherStops).toBeGreaterThan(0);
  });

  it("stops the window at the time limit", async () => {
    const window = pc.open();
    pc.windowOpens();
    await vi.advanceTimersByTimeAsync(LIMIT - 1);
    expect(pc.runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(window.done).resolves.toBe("timed-out");
    expect(pc.runs).toEqual([kill(4242)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the window when the app's own signal says so", async () => {
    const controller = new AbortController();
    const window = pc.open({ signal: controller.signal });
    pc.windowOpens();
    await settle();
    controller.abort();
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(4242)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts nothing when the signal had already ended", async () => {
    const window = pc.open({ signal: AbortSignal.abort() });
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.started).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tries once more when the window is still there after 3 seconds", async () => {
    const works = pc.onKill;
    pc.onKill = () => {
      pc.onKill = works;
    };
    const window = pc.open();
    pc.windowOpens();
    window.cancel();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(pc.runs).toEqual([kill(4242)]);
    await vi.advanceTimersByTimeAsync(200);
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(4242), kill(4242)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says so when the window is still there after the second try", async () => {
    pc.onKill = () => undefined;
    const controller = new AbortController();
    const window = pc.open({ signal: controller.signal });
    pc.windowOpens();
    window.cancel();
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(window.done).resolves.toBe("stop-failed");
    expect(pc.runs).toEqual([kill(4242), kill(4242)]);
    expect(pc.launcherStops).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
  });

  it("believes the check and not taskkill when taskkill can't be started", async () => {
    pc.onKill = () => {
      throw new Error("no taskkill");
    };
    const window = pc.open();
    pc.windowOpens();
    window.cancel();
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(window.done).resolves.toBe("stop-failed");
  });

  it("never stops a program that got the window's old id", async () => {
    const window = pc.open();
    pc.windowOpens();
    await settle();
    // The window closes, and Windows gives its id to another program straight away.
    pc.onKill = () => {
      pc.exited.resolve({ code: 0 });
    };
    window.cancel();
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(window.done).resolves.toBe("cancelled");
    expect(pc.runs).toEqual([kill(4242)]);
    expect(pc.running.has(4242)).toBe(true);
  });

  it.each([[""], ["abc"], ["12 34"], ["12.5"], ["-5"], ["0"], ["99999999999999999999"], [null], [new Error("no PowerShell")]])(
    "reports a window that didn't open: %j",
    async (line) => {
      const controller = new AbortController();
      const window = pc.open({ signal: controller.signal });
      pc.line.resolve(line);
      const failure = await window.done.then(
        () => null,
        (err: unknown) => err,
      );
      expect(failure).toBeInstanceOf(SignInWindowError);
      expect(failure).toMatchObject({ message: "The sign-in window could not be opened.", ...(line instanceof Error ? { cause: line } : {}) });
      expect(pc.runs).toEqual([]);
      expect(pc.launcherStops).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(controller.signal, "abort")).toEqual([]);
    },
  );

  it("closes the window when the launcher was ended from outside", async () => {
    const window = pc.open();
    pc.windowOpens();
    await settle();
    pc.exited.resolve({ code: 1 });
    await expect(window.done).resolves.toBe("closed");
    expect(pc.runs).toEqual([kill(4242)]);
  });

  it("says so when the launcher was ended and the window can't be closed", async () => {
    pc.onKill = () => undefined;
    const window = pc.open();
    pc.windowOpens();
    await settle();
    pc.exited.resolve({ code: 1 });
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(window.done).resolves.toBe("stop-failed");
  });

  it("refuses Claude without the app's own folder, before starting anything", () => {
    expect(() => pc.open({ env: childEnv(ENV) })).toThrow(/own folder/);
    // Whatever the program is called, this is Claude's sign-in.
    expect(() => pc.open({ tool: "C:\\Tools\\cc.exe", env: childEnv(ENV) })).toThrow(/own folder/);
    expect(pc.started).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses a path with a double quote, before starting anything", () => {
    expect(() => pc.open({ tool: 'C:\\a"b\\claude.exe' })).toThrow(SignInWindowError);
    expect(pc.started).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not open a window on other systems, and says so", () => {
    expect(() =>
      openSignInWindow({ tool: "/usr/bin/agy", args: GEMINI_SIGN_IN, env: childEnv({}), timeoutMs: LIMIT }, { ...pc.deps, platform: "linux" }),
    ).toThrow("only on Windows and on a Mac");
    expect(pc.started).toEqual([]);
  });
});

describe("startLauncher", () => {
  const env = childEnv(process.env);
  const start = (code: string) => startLauncher(process.execPath, ["-e", code], env);

  it("gives the first line while the program is still running, then its exit code", async () => {
    const launcher = start("process.stdin.resume(); console.error('not read'); console.log('123'); setTimeout(() => { console.log('later'); process.exit(3); }, 300)");
    await expect(launcher.firstLine).resolves.toBe("123");
    await expect(launcher.exited).resolves.toEqual({ code: 3 });
  });

  it("gives null when the program ends without a line", async () => {
    const launcher = start("process.exit(0)");
    await expect(launcher.firstLine).resolves.toBeNull();
    await expect(launcher.exited).resolves.toEqual({ code: 0 });
  });

  it("stops reading a line that never ends", async () => {
    const launcher = start("process.stdout.write('9'.repeat(5000)); setInterval(() => {}, 1000)");
    const line = await launcher.firstLine;
    expect(typeof line === "string" && /^9{65,}$/.test(line)).toBe(true);
    launcher.stop();
    await expect(launcher.exited).resolves.toEqual({ code: null });
  });

  it("gives the reason when the program can't be started", async () => {
    const launcher = startLauncher(path.join(path.dirname(process.execPath), "definitely-not-here-xyz"), [], env);
    await expect(launcher.firstLine).resolves.toBeInstanceOf(Error);
    await expect(launcher.exited).resolves.toEqual({ code: null });
    launcher.stop();
  });
});

describe("the Mac script", () => {
  it("quotes any path for the shell", () => {
    expect(shellQuote("/Applications/My Tools/claude")).toBe("'/Applications/My Tools/claude'");
    expect(shellQuote("/Users/mary o'neil/bin/claude")).toBe("'/Users/mary o'\\''neil/bin/claude'");
    expect(shellQuote('a"b$HOME`id`\\')).toBe("'a\"b$HOME`id`\\'");
  });

  const names =
    "ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|ANTHROPIC_PROFILE|CLAUDE_CODE_OAUTH_TOKEN|AGY_ADC_AUTH|CLAUDE_CONFIG_DIR|CLAUDE_CODE_USE_*";
  const clean = ["shopt -s nocasematch", "for name in $(compgen -e); do", '  case "$name" in', `    ${names}) unset "$name" ;;`, "  esac", "done"];

  it("writes its process id, drops the billing variables, sets the app's folder, then becomes Claude", () => {
    expect(macScript({ tool: "/Users/mary o'neil/bin/claude", args: CLAUDE_SIGN_IN, claudeFolder: "/Users/mary o'neil/data/claude-signin", idFile: "/tmp/a b/pid" })).toBe(
      [
        "#!/bin/bash",
        "echo \"$$\" > '/tmp/a b/pid' || exit 1",
        ...clean,
        "export CLAUDE_CONFIG_DIR='/Users/mary o'\\''neil/data/claude-signin'",
        "exec '/Users/mary o'\\''neil/bin/claude' auth login --claudeai",
        "",
      ].join("\n"),
    );
  });

  it("sets no Claude folder for Gemini", () => {
    expect(macScript({ tool: "/opt/homebrew/bin/agy", args: GEMINI_SIGN_IN, claudeFolder: undefined, idFile: "/tmp/x/pid" })).toBe(
      ["#!/bin/bash", "echo \"$$\" > '/tmp/x/pid' || exit 1", ...clean, "exec '/opt/homebrew/bin/agy' login", ""].join("\n"),
    );
  });
});

describe("the window on a Mac", () => {
  let dir: string;
  let running: Set<number>;
  let signals: [number, string][];
  let opened: { command: string; args: readonly string[]; script: string }[];
  /** What Terminal does with the file it is given. */
  let terminal: (folder: string) => RunResult;
  /** Which signals the tool obeys. */
  let obeys: string[];

  const folderOf = (file: string): string => path.dirname(file);
  const writeId = (folder: string, pid: number): RunResult => {
    running.add(pid);
    writeFileSync(path.join(folder, "pid"), `${pid}\n`);
    return result({});
  };
  const macDeps = (): SignInWindowDeps => ({
    platform: "darwin",
    tempDir: dir,
    times: { idMs: 200, goneMs: 60, pollMs: 5 },
    startLauncher: () => {
      throw new Error("a Mac has no PowerShell");
    },
    run: (command, options) => {
      if (options.signal?.aborted === true) return Promise.reject(new Error("stopped before it started"));
      const file = options.args.at(-1) ?? "";
      opened.push({ command, args: options.args, script: readFileSync(file, "utf8") });
      return Promise.resolve(terminal(folderOf(file)));
    },
    isRunning: (pid) => running.has(pid),
    sendSignal: (pid, signal) => {
      signals.push([pid, signal]);
      if (obeys.includes(signal)) running.delete(pid);
    },
  });
  const open = (options: Partial<SignInWindowOptions> = {}) =>
    openSignInWindow(
      { tool: "/Users/mary o'neil/bin/claude", args: CLAUDE_SIGN_IN, env: childEnv({}, "/data/claude-signin"), timeoutMs: 10_000, ...options },
      macDeps(),
    );
  const until = async (ready: () => boolean): Promise<void> => {
    await vi.waitFor(() => {
      if (!ready()) throw new Error("not yet");
    }, 5_000);
  };
  const scriptFolder = (): string => folderOf(opened[0]?.args.at(-1) ?? "");

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-mac-window-"));
    running = new Set();
    signals = [];
    opened = [];
    obeys = ["SIGTERM", "SIGKILL"];
    terminal = (folder) => writeId(folder, 501);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("opens a private script in Terminal, waits for the tool to end, and removes the script", async () => {
    let modes: number[] = [];
    terminal = (folder) => {
      modes = [statSync(folder).mode & 0o777, statSync(path.join(folder, "sign-in.command")).mode & 0o777];
      return writeId(folder, 501);
    };
    const window = open();
    await until(() => opened.length === 1);
    const file = path.join(scriptFolder(), "sign-in.command");
    expect(opened).toEqual([
      {
        command: "/usr/bin/open",
        args: ["-a", "Terminal", file],
        script: macScript({
          tool: "/Users/mary o'neil/bin/claude",
          args: CLAUDE_SIGN_IN,
          claudeFolder: "/data/claude-signin",
          idFile: path.join(scriptFolder(), "pid"),
        }),
      },
    ]);
    expect(path.dirname(scriptFolder())).toBe(dir);
    // Windows keeps no such bits, so there they always read as open to all.
    expect(modes).toEqual(process.platform === "win32" ? [0o666, 0o666] : [0o700, 0o700]);

    await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(file)).toBe(true);
    running.delete(501);
    await expect(window.done).resolves.toBe("closed");
    expect(signals).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("asks the tool to stop on cancel", async () => {
    const window = open();
    await until(() => running.has(501));
    window.cancel();
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    expect(signals).toEqual([[501, "SIGTERM"]]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("ends the tool when asking is not enough", async () => {
    obeys = ["SIGKILL"];
    const window = open({ timeoutMs: 80 });
    await expect(window.done).resolves.toBe("timed-out");
    expect(signals).toEqual([
      [501, "SIGTERM"],
      [501, "SIGKILL"],
    ]);
  });

  it("says so when the tool is still running after both", async () => {
    obeys = [];
    const window = open();
    await until(() => running.has(501));
    window.cancel();
    await expect(window.done).resolves.toBe("stop-failed");
    expect(signals).toHaveLength(2);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("takes the script away when cancelled before the process id arrives, so it can't start later", async () => {
    terminal = () => result({});
    const window = open();
    await until(() => opened.length === 1);
    const idFile = path.join(scriptFolder(), "pid");
    window.cancel();
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    expect(() => {
      writeFileSync(idFile, "501\n");
    }).toThrow(/ENOENT/);
    expect(signals).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("starts nothing when cancelled at once", async () => {
    const window = open();
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    expect(opened).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("stops the tool when its id was written while the script was being taken away", async () => {
    terminal = () => result({});
    const window = open();
    await until(() => opened.length === 1);
    window.cancel();
    // Nothing has run yet since the cancel, so the app has not seen this id.
    writeId(scriptFolder(), 501);
    await expect(window.done).resolves.toBe("cancelled");
    expect(signals).toEqual([[501, "SIGTERM"]]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("does not take a half-written process id", async () => {
    terminal = (folder) => {
      writeFileSync(path.join(folder, "pid"), "50");
      return result({});
    };
    const window = open();
    await until(() => opened.length === 1);
    await new Promise((r) => setTimeout(r, 40));
    writeId(scriptFolder(), 501);
    await new Promise((r) => setTimeout(r, 40));
    window.cancel();
    await expect(window.done).resolves.toBe("cancelled");
    expect(signals).toEqual([[501, "SIGTERM"]]);
  });

  it("reports it when Terminal can't be opened", async () => {
    terminal = () => result({ exitCode: 1 });
    await expect(open().done).rejects.toThrow("The sign-in window could not be opened.");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("reports it when the script can't be written", async () => {
    renameSync(dir, `${dir}-gone`);
    try {
      await expect(open().done).rejects.toThrow("The sign-in window could not be opened.");
      expect(opened).toEqual([]);
    } finally {
      renameSync(`${dir}-gone`, dir);
    }
  });
});
