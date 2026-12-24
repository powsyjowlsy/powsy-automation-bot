import path from "node:path";
import { TOOL_IDS } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findWinget, installScript, openInstallWindow, type InstallWindow, type InstallWindowDeps } from "../src/proc/installWindow.js";
import { childEnv, type ChildEnv } from "../src/proc/run.js";
import type { LauncherEnd } from "../src/proc/signInWindow.js";

const SYSTEM32 = "C:\\Windows\\System32";
const POWERSHELL = `${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`;
const WINGET = "C:\\Users\\Mary O'Neil\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe";

/** What PowerShell makes of a single-quoted text, and of the rest of the line after it. */
function readQuoted(text: string): string {
  const inside = /^'((?:[^']|'')*)'/.exec(text)?.[1];
  if (inside === undefined) throw new Error(`Not a quoted text: ${text}`);
  return inside.replaceAll("''", "'");
}

/** The command line the window runs. */
const commandLine = (script: string): string => readQuoted(script.slice(script.indexOf("-ArgumentList ") + "-ArgumentList ".length));

describe("the install command", () => {
  it.each([
    ["claude-code", "Anthropic.ClaudeCode"],
    ["antigravity", "Google.AntigravityCLI"],
    ["ffmpeg", "Gyan.FFmpeg.Essentials"],
  ] as const)("for %s is winget with fixed words", (tool, id) => {
    expect(commandLine(installScript("C:\\Windows", "C:\\Apps\\winget.exe", tool))).toBe(
      `"${POWERSHELL}" -NoProfile -Command "& 'C:\\Apps\\winget.exe' install --id ${id} --exact --source winget; ` +
        "if ($LASTEXITCODE -ne 0) { [Console]::WriteLine(''); " +
        "[Console]::WriteLine('The install did not finish. The reason is above. Press Enter to close this window.'); " +
        '$Host.UI.RawUI.FlushInputBuffer(); $null = [Console]::ReadLine() }"',
    );
  });

  it("opens in its own window, outside the program's folder, and prints only the window's process id", () => {
    const script = installScript("C:\\Windows", WINGET, "ffmpeg");
    expect(script.startsWith(`$p = Start-Process -FilePath '${SYSTEM32}\\conhost.exe' -ArgumentList '`)).toBe(true);
    expect(script.endsWith(`' -WorkingDirectory '${SYSTEM32}' -PassThru; $null = $p.Handle; [Console]::Out.WriteLine($p.Id); $p.WaitForExit()`)).toBe(true);
  });

  it("accepts no terms and hides no questions", () => {
    for (const tool of TOOL_IDS) expect(installScript("C:\\Windows", WINGET, tool)).not.toMatch(/accept|silent|disable-interactivity|--force|-h\b|override/i);
  });

  it.each(["C:\\Users\\Mary O'Neil\\winget.exe", "C:\\a\u2018b\u2019c\\$env;x & y\\winget.exe"])("keeps the path in one piece: %s", (winget) => {
    const doubled = winget.replace(/['\u2018\u2019]/g, "$&$&");
    // PowerShell reads doubled curly quotes as one too, on both levels.
    const line = commandLine(installScript("C:\\Windows", winget, "ffmpeg")).replace(/([\u2018\u2019])\1/g, "$1");
    expect(line).toContain(`"& '${doubled}' install --id Gyan.FFmpeg.Essentials `);
  });

  it("refuses a path with a double quote", () => {
    expect(() => installScript("C:\\Windows", 'C:\\a" & calc "\\winget.exe', "ffmpeg")).toThrow("double quote");
  });
});

describe("the install window", () => {
  let started: { command: string; args: readonly string[]; env: ChildEnv }[];
  let line: (value: string | Error | null) => void;
  let exit: (end: LauncherEnd) => void;
  let stops: number;
  let running: Set<number>;
  let deps: InstallWindowDeps;
  const env = childEnv({ SystemRoot: "C:\\Windows", ANTHROPIC_API_KEY: "made up" });

  beforeEach(() => {
    vi.useFakeTimers();
    started = [];
    stops = 0;
    running = new Set([4242]);
    deps = {
      startLauncher: (command, args, given) => {
        started.push({ command, args, env: given });
        return {
          pid: 77,
          firstLine: new Promise((resolve) => (line = resolve)),
          exited: new Promise((resolve) => (exit = resolve)),
          stop: () => {
            stops += 1;
            exit({ code: null });
          },
        };
      },
      isRunning: (pid) => running.has(pid),
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const open = (): InstallWindow => openInstallWindow({ winget: WINGET, tool: "ffmpeg", env }, deps);
  function watch(window: InstallWindow): { over: () => boolean } {
    let over = false;
    void window.done.then(() => (over = true));
    return { over: () => over };
  }

  it("starts one hidden program with the cleaned variables", () => {
    open();
    expect(started).toEqual([{ command: POWERSHELL, args: ["-NoProfile", "-NonInteractive", "-Command", installScript("C:\\Windows", WINGET, "ffmpeg")], env }]);
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
  });

  it("waits for as long as the window is open, without any time limit", async () => {
    const seen = watch(open());
    line("4242");
    await vi.advanceTimersByTimeAsync(48 * 60 * 60_000);
    expect(seen.over()).toBe(false);
    expect(stops).toBe(0);
    exit({ code: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.over()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("can only be let go of: nothing in it closes the window", async () => {
    const window = open();
    expect(Object.keys(window).sort()).toEqual(["done", "letGo"]);
    const seen = watch(window);
    line("4242");
    window.letGo();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.over()).toBe(true);
    expect(stops).toBe(1);
    expect(running.has(4242)).toBe(true);
    expect(started).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes on waiting for the window when something else ended the hidden program", async () => {
    const seen = watch(open());
    line("4242");
    exit({ code: 1 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen.over()).toBe(false);
    running.delete(4242);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.over()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[""], ["abc"], ["0"], [null], [new Error("no PowerShell")]])("reports a window that didn't open: %j", async (answer) => {
    const window = open();
    line(answer);
    await expect(window.done).rejects.toThrow("The install window could not be opened.");
  });
});

describe("findWinget", () => {
  const LOCAL = "C:\\Users\\mary\\AppData\\Local";
  const find = (files: readonly string[], platform: NodeJS.Platform = "win32") => {
    const looked: string[] = [];
    const isExecutable = (file: string): Promise<boolean> => {
      looked.push(file);
      return Promise.resolve(files.includes(file));
    };
    return { looked, found: findWinget({ env: { Path: "C:\\Windows", LOCALAPPDATA: LOCAL }, platform, isExecutable }) };
  };

  it("looks on PATH, then where Windows keeps it", async () => {
    await expect(find(["C:\\Windows\\winget.exe"]).found).resolves.toBe("C:\\Windows\\winget.exe");
    const usual = path.win32.join(LOCAL, "Microsoft", "WindowsApps", "winget.exe");
    await expect(find([usual]).found).resolves.toBe(usual);
    await expect(find([]).found).resolves.toBeNull();
  });

  it("looks nowhere on a Mac", async () => {
    const { looked, found } = find(["C:\\Windows\\winget.exe"], "darwin");
    await expect(found).resolves.toBeNull();
    expect(looked).toEqual([]);
  });
});
