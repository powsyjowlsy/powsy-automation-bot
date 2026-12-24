import path from "node:path";
import type { ToolId } from "@powsy/shared";
import { findExecutable, findInFolders, readEnv, type ChildEnv, type FindExecutableDeps } from "./run.js";
import { consoleWindowScript, isRunning, powershellQuote, startLauncher, toProcessId, windowsPrograms, type SignInWindowDeps } from "./signInWindow.js";

/*
 * Opens winget in a window the user can see, where they answer its questions themselves. The
 * app never closes that window: an install that is cut off can leave half a program behind.
 * It only learns when the window is gone, which does not mean the install worked: look for
 * the tool afterwards.
 */

/** What winget calls each tool. Nothing else can be installed. */
const PACKAGES: Readonly<Record<ToolId, string>> = {
  "claude-code": "Anthropic.ClaudeCode",
  antigravity: "Google.AntigravityCLI",
  ffmpeg: "Gyan.FFmpeg.Essentials",
};

const NOT_FINISHED = "The install did not finish. The reason is above. Press Enter to close this window.";
/** How often to look for the window when the hidden program can't tell any more. */
const POLL_MS = 1_000;

export interface InstallWindowOptions {
  /** Full path of winget. */
  readonly winget: string;
  readonly tool: ToolId;
  readonly env: ChildEnv;
}

export interface InstallWindow {
  /** Resolves when the window is gone, or was let go of. Rejects when it could not be opened. */
  readonly done: Promise<void>;
  /** For closing the app: stops watching. The window stays open and the install goes on. */
  readonly letGo: () => void;
}

export type InstallWindowDeps = Pick<SignInWindowDeps, "startLauncher" | "isRunning">;

/**
 * winget would run in the window by itself, but then the window closes with it and takes the
 * reason for a failure along. conhost always ends with 0, so the app could not tell either.
 * That is why a small PowerShell command around winget waits for Enter after a failure. Keys
 * pressed during the install are dropped first, or an old Enter would close the window.
 */
export function installScript(systemRoot: string, winget: string, tool: ToolId): string {
  if (winget.includes('"')) throw new Error("winget can't be started, because its path has a double quote in it.");
  const { system32, conhost, powershell } = windowsPrograms(systemRoot);
  const command =
    `& ${powershellQuote(winget)} install --id ${PACKAGES[tool]} --exact --source winget; ` +
    `if ($LASTEXITCODE -ne 0) { [Console]::WriteLine(''); [Console]::WriteLine('${NOT_FINISHED}'); ` +
    "$Host.UI.RawUI.FlushInputBuffer(); $null = [Console]::ReadLine() }";
  // The window can outlive the app, so it must not keep the app's own folder in use.
  return consoleWindowScript(conhost, `"${powershell}" -NoProfile -Command "${command}"`, system32);
}

export function openInstallWindow({ winget, tool, env }: InstallWindowOptions, deps: InstallWindowDeps = { startLauncher, isRunning }): InstallWindow {
  const systemRoot = readEnv(env, "SystemRoot") ?? "C:\\Windows";
  const launcher = deps.startLauncher(windowsPrograms(systemRoot).powershell, ["-NoProfile", "-NonInteractive", "-Command", installScript(systemRoot, winget, tool)], env);
  let letGo = false;
  /** Asked again after every wait. */
  const isLetGo = (): boolean => letGo;

  const watch = async (): Promise<void> => {
    const line = await launcher.firstLine;
    const pid = typeof line === "string" ? toProcessId(line) : null;
    if (isLetGo()) return;
    if (pid === null) {
      launcher.stop();
      throw new Error("The install window could not be opened.", line instanceof Error ? { cause: line } : undefined);
    }
    const { code } = await launcher.exited;
    // It ends with 0 only after the window has closed. Otherwise something else ended it.
    while (code !== 0 && !isLetGo() && deps.isRunning(pid)) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  };

  return {
    done: watch(),
    letGo: () => {
      letGo = true;
      launcher.stop();
    },
  };
}

/** Full path of winget, or null. Only looks at files, so it can be asked at any time. */
export async function findWinget(deps: FindExecutableDeps): Promise<string | null> {
  if (deps.platform !== "win32") return null;
  const local = readEnv(deps.env, "LOCALAPPDATA");
  return (
    (await findExecutable("winget", deps)) ??
    (local === undefined ? null : await findInFolders("winget", [path.win32.join(local, "Microsoft", "WindowsApps")], deps))
  );
}
