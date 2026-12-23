import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findTool, type FindToolDeps } from "../src/proc/findTool.js";
import { ProcessStartError, type RunOptions, type RunResult } from "../src/proc/run.js";
import { result } from "./harness.js";
import { makeStandIn } from "./standIn.js";

const HOME = "C:\\Users\\Mary O'Neil";
const LOCAL = `${HOME}\\AppData\\Local`;
const PACKAGES = `${LOCAL}\\Microsoft\\WinGet\\Packages`;
const SOURCE = "Microsoft.Winget.Source_8wekyb3d8bbwe";

interface Fake {
  files?: string[];
  folders?: Record<string, string[]>;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  registry?: RunResult | Error;
}

interface Started {
  readonly command: string;
  readonly args: readonly string[];
}

function deps(f: Fake, started: Started[] = [], looked: string[] = []): FindToolDeps {
  return {
    env: f.env ?? { Path: "C:\\Windows", SystemRoot: "C:\\Windows", USERPROFILE: HOME, LOCALAPPDATA: LOCAL },
    platform: f.platform ?? "win32",
    homeDir: f.homeDir ?? HOME,
    isExecutable: (file) => {
      looked.push(file);
      return Promise.resolve((f.files ?? []).includes(file));
    },
    listFolders: (dir) => Promise.resolve(f.folders?.[dir] ?? []),
    run: (command: string, options: RunOptions) => {
      started.push({ command, args: options.args });
      const answer = f.registry ?? result({ exitCode: 1 });
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

const registryPath = (value: string, type = "REG_EXPAND_SZ"): RunResult => result({ stdout: `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    ${type}    ${value}\r\n\r\n` });

describe("findTool on Windows", () => {
  it("takes the one on PATH first, without starting anything", async () => {
    const started: Started[] = [];
    const files = ["C:\\Windows\\claude.exe", `${HOME}\\.local\\bin\\claude.exe`];
    await expect(findTool("claude", deps({ files }, started))).resolves.toBe("C:\\Windows\\claude.exe");
    expect(started).toEqual([]);
  });

  it("reads the user's Path from the registry with one fixed command", async () => {
    const started: Started[] = [];
    const file = `${HOME}\\Tools and more\\agy.exe`;
    const registry = registryPath(`C:\\Other;%userprofile%\\Tools and more;%NOT_SET%\\bin`);
    await expect(findTool("agy", deps({ files: [file], registry }, started))).resolves.toBe(file);
    expect(started).toEqual([{ command: "C:\\Windows\\System32\\reg.exe", args: ["query", "HKCU\\Environment", "/v", "Path"] }]);
  });

  it("reads a plain registry value too", async () => {
    await expect(findTool("agy", deps({ files: ["D:\\agy\\agy.exe"], registry: registryPath("D:\\agy", "REG_SZ") }))).resolves.toBe("D:\\agy\\agy.exe");
  });

  it.each([
    ["claude", `${HOME}\\.local\\bin\\claude.exe`],
    ["agy", `${LOCAL}\\agy\\bin\\agy.exe`],
    ["ffmpeg", `${LOCAL}\\Microsoft\\WinGet\\Links\\ffmpeg.exe`],
  ])("finds %s in the folder its installer uses", async (name, file) => {
    await expect(findTool(name, deps({ files: [file] }))).resolves.toBe(file);
  });

  it("still looks in the fixed folders when the registry can't be read", async () => {
    const file = `${HOME}\\.local\\bin\\claude.exe`;
    for (const registry of [new ProcessStartError("reg.exe", "ENOENT", null), result({ timedOut: true, exitCode: null }), result({ stdout: "garbage" })]) {
      await expect(findTool("claude", deps({ files: [file], registry }))).resolves.toBe(file);
    }
  });

  it("works out the local folder when LOCALAPPDATA is not set", async () => {
    const file = `${LOCAL}\\agy\\bin\\agy.exe`;
    await expect(findTool("agy", deps({ files: [file], env: {} }))).resolves.toBe(file);
  });

  it.each([
    ["claude", `Anthropic.ClaudeCode_${SOURCE}`],
    ["agy", `Google.AntigravityCLI_${SOURCE}`],
  ])("finds %s in its own WinGet package only", async (name, pkg) => {
    const folders = { [PACKAGES]: ["Someone.Else_1", pkg] };
    const file = `${PACKAGES}\\${pkg}\\${name}.exe`;
    const looked: string[] = [];
    await expect(findTool(name, deps({ files: [`${PACKAGES}\\Someone.Else_1\\${name}.exe`, file], folders }, [], looked))).resolves.toBe(file);
    expect(looked.some((f) => f.includes("Someone.Else"))).toBe(false);
  });

  it("finds FFmpeg inside its WinGet package, the newest version first", async () => {
    const pkg = `${PACKAGES}\\Gyan.FFmpeg.Essentials_${SOURCE}`;
    const folders = { [PACKAGES]: [`Gyan.FFmpeg.Essentials_${SOURCE}`], [pkg]: ["ffmpeg-9.1-build", "ffmpeg-10.0-build"] };
    const files = ["ffmpeg-9.1-build", "ffmpeg-10.0-build"].map((v) => `${pkg}\\${v}\\bin\\ffprobe.exe`);
    await expect(findTool("ffprobe", deps({ files, folders }))).resolves.toBe(`${pkg}\\ffmpeg-10.0-build\\bin\\ffprobe.exe`);
  });

  it("refuses .cmd shims everywhere it looks", async () => {
    const looked: string[] = [];
    const files = ["C:\\Windows\\claude.cmd", `${HOME}\\.local\\bin\\claude.cmd`, `${LOCAL}\\Microsoft\\WinGet\\Links\\claude.cmd`, "C:\\npm\\claude.cmd"];
    await expect(findTool("claude", deps({ files, registry: registryPath("C:\\npm") }, [], looked))).resolves.toBeNull();
    expect(looked.some((f) => f.startsWith("C:\\npm\\"))).toBe(true);
    expect(looked.every((f) => /\.(exe|com)$/.test(f))).toBe(true);
  });

  it("searches afresh every time, so a tool installed while the app is open is found", async () => {
    const files: string[] = [];
    const started: Started[] = [];
    const d = deps({ files }, started);
    await expect(findTool("agy", d)).resolves.toBeNull();
    files.push(`${LOCAL}\\agy\\bin\\agy.exe`);
    await expect(findTool("agy", d)).resolves.toBe(`${LOCAL}\\agy\\bin\\agy.exe`);
    expect(started.length).toBe(2);
  });
});

describe("findTool on other systems", () => {
  const env = { PATH: "/usr/bin" };

  it.each(["/Users/Mary O'Neil/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude"])("finds %s on a Mac", async (file) => {
    const started: Started[] = [];
    await expect(findTool("claude", deps({ files: [file], env, platform: "darwin", homeDir: "/Users/Mary O'Neil" }, started))).resolves.toBe(file);
    expect(started).toEqual([]);
  });

  it("only uses PATH elsewhere", async () => {
    const files = ["/opt/homebrew/bin/claude"];
    await expect(findTool("claude", deps({ files, env, platform: "linux", homeDir: "/home/me" }))).resolves.toBeNull();
  });
});

describe("findTool on this machine", () => {
  it("finds a real file outside PATH, in a home folder with a space and an apostrophe", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "powsy-find-"));
    try {
      const homeDir = path.join(dir, "Mary O'Neil");
      // A name no real install has. Linux has no extra folders, so it is told to look like a Mac.
      const file = makeStandIn(path.join(homeDir, ".local", "bin"), "powsy-stand-in");
      const platform = process.platform === "win32" ? "win32" : "darwin";
      const found = await findTool("powsy-stand-in", { env: { PATH: "" }, platform, homeDir, run: () => Promise.resolve(result({ exitCode: 1 })) });
      expect(found).toBe(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
