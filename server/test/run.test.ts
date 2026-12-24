import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { childEnv, findExecutable, ProcessStartError, readEnv, runProcess } from "../src/proc/run.js";
import { makeStandIn, removeStandInFolder } from "./standIn.js";

const node = process.execPath;

/** Every variable that could move the bill from the user's plans to something else. */
const BILLING_VARS = [
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_PROFILE",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_SOMETHING_NEW",
  "AGY_ADC_AUTH",
];

describe("childEnv", () => {
  it("drops ANTHROPIC_API_KEY in any letter case and keeps everything else", () => {
    const out = childEnv({ ANTHROPIC_API_KEY: "a", anthropic_api_key: "b", Anthropic_Api_Key: "c", PATH: "/bin", HOME: "/h" });
    expect(out).toEqual({ PATH: "/bin", HOME: "/h" });
  });

  it("also drops Gemini and Google API keys", () => {
    const out = childEnv({ GEMINI_API_KEY: "g", google_api_key: "k", GOOGLE_APPLICATION_CREDENTIALS_HINT: "kept", PATH: "/bin" });
    expect(out).toEqual({ GOOGLE_APPLICATION_CREDENTIALS_HINT: "kept", PATH: "/bin" });
  });

  it.each([...BILLING_VARS, "CLAUDE_CONFIG_DIR"])("drops %s in any letter case", (name) => {
    const odd = name.replace(/../g, (two) => two.charAt(0).toLowerCase() + two.charAt(1)); // aNtHrOpIc...
    expect(childEnv({ [name]: "a", [name.toLowerCase()]: "b", [odd]: "c", PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });

  it("keeps variables that only look alike", () => {
    const kept = { CLAUDE_CODE_USER: "a", MY_ANTHROPIC_BASE_URL: "b", AGY_ADC_AUTH_HINT: "c" };
    expect(childEnv(kept)).toEqual(kept);
  });

  it("swaps an inherited Claude folder for the one it is given", () => {
    expect(childEnv({ claude_config_dir: "/home/me/.claude", PATH: "/bin" }, "/data/claude-signin")).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/data/claude-signin" });
  });
});

describe("readEnv", () => {
  it("finds Path on Windows-style env", () => {
    expect(readEnv({ Path: "C:\\x" }, "PATH")).toBe("C:\\x");
  });
});

describe("findExecutable", () => {
  it("only accepts .exe/.com on Windows, never .cmd shims", async () => {
    const seen: string[] = [];
    const found = await findExecutable("claude", {
      platform: "win32",
      env: { Path: "C:\\npm;C:\\Users\\me\\.local\\bin" },
      isExecutable: (f) => {
        seen.push(f);
        return Promise.resolve(f === path.win32.join("C:\\Users\\me\\.local\\bin", "claude.exe"));
      },
    });
    expect(found).toBe("C:\\Users\\me\\.local\\bin\\claude.exe");
    expect(seen.some((f) => f.endsWith(".cmd"))).toBe(false);
  });

  it("returns null when nothing matches", async () => {
    const found = await findExecutable("ffmpeg", { platform: "darwin", env: { PATH: "/a:/b" }, isExecutable: () => Promise.resolve(false) });
    expect(found).toBeNull();
  });

  it("finds a real binary on this machine", async () => {
    const dir = path.dirname(node);
    const name = path.basename(node).replace(/\.exe$/i, "");
    const found = await findExecutable(name, { platform: process.platform, env: { PATH: dir } });
    expect(found).not.toBeNull();
  });
});

describe("runProcess", () => {
  it("captures stdout, stdin and exit code without a shell", async () => {
    const res = await runProcess(node, {
      args: ["-e", "process.stdin.on('data', d => process.stdout.write(String(d).toUpperCase()))", "--", "; echo injected"],
      stdin: "hello",
      timeoutMs: 10_000,
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("HELLO");
    expect(res.timedOut).toBe(false);
  });

  it("never passes a billing variable or the user's Claude folder to the child", async () => {
    try {
      for (const name of [...BILLING_VARS, "CLAUDE_CONFIG_DIR"]) vi.stubEnv(name, "should-not-leak");
      vi.stubEnv("POWSY_TEST_KEPT", "kept");
      const res = await runProcess(node, { args: ["-e", "process.stdout.write(JSON.stringify(process.env))"], timeoutMs: 10_000 });
      expect(res.stdout).toContain("POWSY_TEST_KEPT");
      expect(res.stdout).not.toContain("should-not-leak");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("kills the child on timeout", async () => {
    const res = await runProcess(node, { args: ["-e", "setInterval(() => {}, 1000)"], timeoutMs: 300 });
    expect(res.timedOut).toBe(true);
    expect(res.exitCode).not.toBe(0);
  });

  it("kills the child on abort", async () => {
    const ac = new AbortController();
    const p = runProcess(node, { args: ["-e", "setInterval(() => {}, 1000)"], timeoutMs: 10_000, signal: ac.signal });
    setTimeout(() => {
      ac.abort();
    }, 200);
    const res = await p;
    expect(res.aborted).toBe(true);
  });

  describe("when a tool leaves a helper behind that keeps its output open", () => {
    /** Longer than the test waits, and it ends by itself if the test can't stop it. */
    const HELPER = "setTimeout(() => {}, 30_000)";
    /** Prints the helper's process id. Then `file` gets that and the tool's own, so the test knows both run. */
    const tool = (file: string, then: string): string[] => [
      "-e",
      `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(HELPER)}], { detached: true, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
       c.unref();
       process.stdout.write(String(c.pid), () => require("node:fs").writeFileSync(${JSON.stringify(file)}, c.pid + " " + process.pid + "\\n"));
       ${then}`,
    ];
    const ENDS = "";
    const STAYS = "setInterval(() => {}, 1000);";
    const LIMIT_MS = 60_000;

    const isRunning = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        expect(err).toMatchObject({ code: "ESRCH" });
        return false;
      }
    };

    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), "powsy-run-"));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    });

    it.each([
      ["the time limit, after the tool itself ended", ENDS, "timedOut", 0],
      ["the time limit, while the tool still runs", STAYS, "timedOut", null],
      ["a stop, after the tool itself ended", ENDS, "aborted", 0],
      ["a stop, while the tool still runs", STAYS, "aborted", null],
    ] as const)("holds %s", async (_what, then, why, exitCode) => {
      const file = path.join(dir, "ids.txt");
      const stop = new AbortController();
      const timers = vi.spyOn(globalThis, "setTimeout");
      const running = runProcess(node, { args: tool(file, then), timeoutMs: LIMIT_MS, signal: stop.signal });
      const limit = timers.mock.calls.find(([, ms]) => ms === LIMIT_MS)?.[0];
      // How long two programs need to start depends on the computer, so nothing here counts on it.
      const ids = (): string => (existsSync(file) ? readFileSync(file, "utf8") : "");
      await expect.poll(ids, { timeout: 15_000 }).toMatch(/^\d+ \d+\n$/);
      const [helper = 0, self = 0] = ids().split(" ").map(Number);
      try {
        // Gone is not enough: Node has to have noticed it, or the stop still counts as what ended it.
        if (then === ENDS) await expect.poll(() => process.getActiveResourcesInfo()).not.toContain("ProcessWrap");
        else expect(isRunning(self)).toBe(true);
        const begin = performance.now();
        if (why === "aborted") stop.abort();
        else limit?.();
        const res = await running;
        const took = performance.now() - begin;
        // Still there, so it was not its end that the answer waited for.
        expect(isRunning(helper)).toBe(true);
        expect(took).toBeLessThan(5000);
        expect(res.stdout).toBe(String(helper));
        expect(res[why]).toBe(true);
        if (exitCode !== null) expect(res.exitCode).toBe(exitCode);
      } finally {
        if (isRunning(helper)) process.kill(helper);
      }
    }, 25_000);
  });

  it("caps output and reports truncation", async () => {
    const res = await runProcess(node, { args: ["-e", "process.stdout.write('x'.repeat(5000))"], timeoutMs: 10_000, maxOutputBytes: 100 });
    expect(res.stdout.length).toBe(100);
    expect(res.truncated).toBe(true);
  });

  it("rejects with ProcessStartError when the program does not exist", async () => {
    await expect(runProcess(path.join(path.dirname(node), "definitely-not-here-xyz"), { args: [], timeoutMs: 5_000 })).rejects.toBeInstanceOf(
      ProcessStartError,
    );
  });
});

describe("starting Claude", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-run-"));
  });
  afterEach(() => {
    removeStandInFolder(dir);
  });

  const PRINT_FOLDER = ["-e", "process.stdout.write(String(process.env.CLAUDE_CONFIG_DIR))"];

  it("refuses to start a program called claude without the app's own folder", async () => {
    const claude = makeStandIn(dir, "claude");
    await expect(runProcess(claude, { args: PRINT_FOLDER, timeoutMs: 10_000 })).rejects.toThrow(/own folder/);
    await expect(runProcess(claude, { args: PRINT_FOLDER, timeoutMs: 10_000, env: childEnv(process.env) })).rejects.toThrow(/own folder/);
    // Refused before the program is looked at, whatever the spelling.
    await expect(runProcess(path.join(dir, "CLAUDE.EXE"), { args: [], timeoutMs: 10_000 })).rejects.toThrow(/own folder/);
  });

  it("starts it with the folder it is given", async () => {
    const claude = makeStandIn(dir, "claude");
    const folder = path.join(dir, "claude-signin");
    const res = await runProcess(claude, { args: PRINT_FOLDER, timeoutMs: 10_000, env: childEnv(process.env, folder) });
    expect(res.stdout).toBe(folder);
  });
});
