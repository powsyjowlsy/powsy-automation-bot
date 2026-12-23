import { readdir } from "node:fs/promises";
import path from "node:path";
import { findExecutable, findInFolders, readEnv, splitPath, type FindExecutableDeps, type RunOptions, type RunResult } from "./run.js";

/*
 * Finds the tools the app starts. A tool installed while the app is open is not on the
 * app's own PATH yet, so after PATH this looks where the installers put things. Nothing is
 * remembered between searches, so a new check always sees what is there now.
 */

export interface FindToolDeps extends FindExecutableDeps {
  readonly homeDir: string;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  /** Names of the folders in `dir`; none when it can't be read. */
  readonly listFolders?: (dir: string) => Promise<readonly string[]>;
}

async function defaultListFolders(dir: string): Promise<readonly string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return []; // Usually not there. Either way it has nothing to offer.
  }
}

/** The user's Path as Windows has it now, which can be newer than the one the app started with. */
async function registryFolders(deps: FindToolDeps): Promise<string[]> {
  const reg = path.win32.join(readEnv(deps.env, "SystemRoot") ?? "C:\\Windows", "System32", "reg.exe");
  let res: RunResult;
  try {
    res = await deps.run(reg, { args: ["query", "HKCU\\Environment", "/v", "Path"], timeoutMs: 5_000, maxOutputBytes: 256 * 1024 });
  } catch {
    return []; // The fixed folders are still searched.
  }
  const value = /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(res.stdout)?.[1] ?? "";
  const expanded = value.replace(/%([^%;]+)%/g, (whole, name: string) => readEnv(deps.env, name) ?? whole);
  return splitPath(expanded, deps.platform).filter((d) => path.win32.isAbsolute(d));
}

/** WinGet's folder names for each tool; the rest of the name is the source it came from. */
const WINGET_PACKAGES: ReadonlyMap<string, RegExp> = new Map([
  ["claude", /^Anthropic\.ClaudeCode_/i],
  ["agy", /^Google\.AntigravityCLI_/i],
  ["ffmpeg", /^Gyan\.FFmpeg/i],
  ["ffprobe", /^Gyan\.FFmpeg/i],
]);

const newestFirst = (a: string, b: string): number => b.localeCompare(a, "en", { numeric: true });

/** Folders of the tool's WinGet package: the package itself, and `<version>\bin` inside it (FFmpeg). */
async function wingetFolders(name: string, packagesDir: string, deps: FindToolDeps): Promise<string[]> {
  const pattern = WINGET_PACKAGES.get(name);
  if (pattern === undefined) return [];
  const listFolders = deps.listFolders ?? defaultListFolders;
  const out: string[] = [];
  for (const pkg of (await listFolders(packagesDir)).filter((n) => pattern.test(n))) {
    const dir = path.win32.join(packagesDir, pkg);
    out.push(dir);
    for (const inner of [...(await listFolders(dir))].sort(newestFirst)) out.push(path.win32.join(dir, inner, "bin"));
  }
  return out;
}

/** Full path of `name`, or null. On Windows only .exe and .com files count. */
export async function findTool(name: string, deps: FindToolDeps): Promise<string | null> {
  const onPath = await findExecutable(name, deps);
  if (onPath !== null) return onPath;

  if (deps.platform === "darwin") {
    return findInFolders(name, [path.posix.join(deps.homeDir, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"], deps);
  }
  if (deps.platform !== "win32") return null;

  const local = readEnv(deps.env, "LOCALAPPDATA") ?? path.win32.join(deps.homeDir, "AppData", "Local");
  const winget = path.win32.join(local, "Microsoft", "WinGet");
  return (
    (await findInFolders(name, await registryFolders(deps), deps)) ??
    (await findInFolders(name, [path.win32.join(deps.homeDir, ".local", "bin"), path.win32.join(local, "agy", "bin"), path.win32.join(winget, "Links")], deps)) ??
    (await findInFolders(name, await wingetFolders(name, path.win32.join(winget, "Packages"), deps), deps))
  );
}
