import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Puts a program called `name` in `dir` that is really Node, so tests can start a
 * "claude" for real without Claude Code being installed or touched. Returns its path.
 */
export function makeStandIn(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  if (process.platform === "win32") {
    const file = path.join(dir, `${name}.exe`);
    copyFileSync(process.execPath, file);
    return file;
  }
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

/** Deletes a folder a stand-in ran from. Windows holds a program's file for a moment after it ended, so this tries again. */
export function removeStandInFolder(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
