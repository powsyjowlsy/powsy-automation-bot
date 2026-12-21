import path from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv, findExecutable, ProcessStartError, readEnv, runProcess } from "../src/proc/run.js";

const node = process.execPath;

describe("childEnv", () => {
  it("drops ANTHROPIC_API_KEY in any letter case and keeps everything else", () => {
    const out = childEnv({ ANTHROPIC_API_KEY: "a", anthropic_api_key: "b", Anthropic_Api_Key: "c", PATH: "/bin", HOME: "/h" });
    expect(out).toEqual({ PATH: "/bin", HOME: "/h" });
  });

  it("also drops Gemini and Google API keys", () => {
    const out = childEnv({ GEMINI_API_KEY: "g", google_api_key: "k", GOOGLE_APPLICATION_CREDENTIALS_HINT: "kept", PATH: "/bin" });
    expect(out).toEqual({ GOOGLE_APPLICATION_CREDENTIALS_HINT: "kept", PATH: "/bin" });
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

  it("never passes ANTHROPIC_API_KEY to the child", async () => {
    const before = process.env["ANTHROPIC_API_KEY"];
    process.env["ANTHROPIC_API_KEY"] = "sk-test-should-not-leak";
    try {
      const res = await runProcess(node, { args: ["-e", "process.stdout.write(String(process.env.ANTHROPIC_API_KEY))"], timeoutMs: 10_000 });
      expect(res.stdout).toBe("undefined");
    } finally {
      if (before === undefined) delete process.env["ANTHROPIC_API_KEY"];
      else process.env["ANTHROPIC_API_KEY"] = before;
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
