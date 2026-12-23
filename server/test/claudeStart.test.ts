import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeSignInDir } from "../src/config.js";
import { createClaudeStarter } from "../src/engines/claudeStart.js";
import { findExecutable, runProcess } from "../src/proc/run.js";
import { makeStandIn } from "./standIn.js";

describe("createClaudeStarter", () => {
  let dir: string;
  let folder: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-claude-"));
    folder = claudeSignInDir(path.join(dir, "Mary O'Neil's data"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives the path, clean variables and the app's own folder, and makes the folder", async () => {
    const env = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/home/me/.claude", anthropic_base_url: "https://example.com", CLAUDE_CODE_USE_VERTEX: "1" };
    const claudeStart = createClaudeStarter({ env, folder, findExecutable: () => Promise.resolve("/bin/claude") });
    expect(existsSync(folder)).toBe(false);
    const start = await claudeStart();
    expect(start).toEqual({ command: "/bin/claude", folder, env: { PATH: "/bin", CLAUDE_CONFIG_DIR: folder } });
    expect(existsSync(folder)).toBe(true);
    // A second start reuses the folder.
    await expect(claudeStart()).resolves.toEqual(start);
  });

  it("is null, and makes nothing, when Claude Code is not installed", async () => {
    const claudeStart = createClaudeStarter({ env: {}, folder, findExecutable: () => Promise.resolve(null) });
    await expect(claudeStart()).resolves.toBeNull();
    expect(existsSync(folder)).toBe(false);
  });

  it("stops when the folder can't be made, instead of falling back to the user's own", async () => {
    const blocked = path.join(dir, "a-file");
    writeFileSync(blocked, "");
    const claudeStart = createClaudeStarter({ env: {}, folder: claudeSignInDir(blocked), findExecutable: () => Promise.resolve("/bin/claude") });
    await expect(claudeStart()).rejects.toThrow(/folder for Claude/);
  });

  it("starts a real program from a path with spaces and an apostrophe, in the app's folder", async () => {
    const bin = path.join(dir, "Mary O'Neil", "my tools");
    const file = makeStandIn(bin, "claude");
    const env = { ...process.env, PATH: bin, Path: bin, CLAUDE_CONFIG_DIR: path.join(dir, "normal"), ANTHROPIC_AUTH_TOKEN: "should-not-leak" };
    const start = await createClaudeStarter({ env, folder, findExecutable: (name) => findExecutable(name, { env: { PATH: bin }, platform: process.platform }) })();
    expect(start?.command).toBe(file);
    if (start === null) return;
    const res = await runProcess(start.command, { args: ["-e", "process.stdout.write(JSON.stringify(process.env))"], timeoutMs: 10_000, env: start.env });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(JSON.stringify(folder));
    expect(res.stdout).not.toContain("should-not-leak");
    expect(res.stdout).not.toContain(JSON.stringify(path.join(dir, "normal")));
  });
});
