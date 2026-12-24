import { TOOL_IDS, TOOLS, ToolsReportSchema, type EngineCheckId, type EngineReport, type ToolId, type ToolStatus, type ToolsReport } from "@powsy/shared";
import { appendLog } from "../db/botLog.js";
import type { Db } from "../db/database.js";
import type { InstallWindow, InstallWindowOptions } from "../proc/installWindow.js";
import type { ChildEnv } from "../proc/run.js";
import type { EngineMonitor } from "./detect.js";

/*
 * Installing Claude Code, Antigravity and FFmpeg from inside the app, one at a time. The
 * person answers every question in the window that opens; the app never closes it. What the
 * page sees comes from looking for the tool again, never from how the window ended.
 */

/** A request that can't be done now, with a reason the user can read. The server answers with this status. */
export class InstallRequestError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "InstallRequestError";
  }
}

export interface InstallToolsDeps {
  readonly db: Db;
  readonly engines: Pick<EngineMonitor, "run">;
  readonly env: ChildEnv;
  readonly findExecutable: (name: string) => Promise<string | null>;
  /** Null when there is nothing to install with, as on a Mac. Starts no program. */
  readonly findWinget: () => Promise<string | null>;
  readonly openWindow: (options: InstallWindowOptions) => InstallWindow;
  readonly now: () => Date;
}

/** The one install that is going on. */
interface Install {
  readonly tool: ToolId;
  state: Exclude<ToolStatus["state"], "idle">;
  window: InstallWindow | null;
}

/** The programs that make up each tool, and the checks that tell whether they are there. */
const PARTS: Readonly<Record<ToolId, { readonly programs: readonly string[]; readonly checks: readonly EngineCheckId[] }>> = {
  "claude-code": { programs: ["claude"], checks: ["claude-installed"] },
  antigravity: { programs: ["agy"], checks: ["antigravity"] },
  ffmpeg: { programs: ["ffmpeg", "ffprobe"], checks: ["ffmpeg", "ffprobe"] },
};

const TRY_AGAIN = "Try again, or install it from the official page.";

export class InstallTools {
  private current: Install | null = null;
  private closing = false;
  /** Why the last install of each tool did not work. */
  private readonly problems = new Map<ToolId, string>();

  constructor(private readonly deps: InstallToolsDeps) {}

  /** Starts no program. */
  async report(): Promise<ToolsReport> {
    const canInstall = (await this.deps.findWinget()) !== null;
    return ToolsReportSchema.parse({
      tools: TOOL_IDS.map((tool) => ({
        tool,
        state: this.current?.tool === tool ? this.current.state : "idle",
        canInstall,
        problem: this.problems.get(tool) ?? null,
      })),
    });
  }

  /** Opens the install window. Answers before the install is done. */
  async install(tool: ToolId): Promise<ToolsReport> {
    this.refuseWhenClosing();
    if (this.current !== null) {
      throw new InstallRequestError(`${TOOLS[this.current.tool].name} is already being installed. Finish in its window, or close it, first.`);
    }
    // From here on every other request is refused, also while winget is looked up.
    const install: Install = { tool, state: "checking", window: null };
    this.current = install;
    try {
      const window = await this.open(tool);
      install.window = window;
      install.state = "installing";
      this.problems.delete(tool);
      void this.finish(install, window);
    } catch (err) {
      this.current = null;
      throw err;
    }
    return this.report();
  }

  /** For closing the app. An open window stays open, and its install goes on without the app. */
  stop(): void {
    this.closing = true;
    this.current?.window?.letGo();
  }

  /** Asked again after every wait, because the app can start closing at any time. */
  private isClosing(): boolean {
    return this.closing;
  }

  private refuseWhenClosing(): void {
    if (this.isClosing()) throw new InstallRequestError("Powsy is closing.");
  }

  private async open(tool: ToolId): Promise<InstallWindow> {
    const { name } = TOOLS[tool];
    const winget = await this.deps.findWinget();
    if (winget === null) throw new InstallRequestError(`Powsy can't install ${name} on this computer. Install it from the official page, then press Check again.`);
    // The page can be older than the last install.
    if (await this.isInstalled(tool)) {
      await this.check(tool, true);
      throw new InstallRequestError(`${name} is already installed.`);
    }
    this.refuseWhenClosing();
    return this.deps.openWindow({ winget, tool, env: this.deps.env });
  }

  /** Never rejects: the page has its answer already, and sees the rest in the report. */
  private async finish(install: Install, window: InstallWindow): Promise<void> {
    const { tool } = install;
    const { name } = TOOLS[tool];
    let problem = `${name} was not found after the install window closed. ${TRY_AGAIN}`;
    try {
      await window.done;
    } catch (err) {
      console.error(`The window to install ${name} could not be opened:`, err);
      problem = `The install window could not be opened. ${TRY_AGAIN}`;
    }
    if (this.isClosing()) return;
    install.state = "checking";
    try {
      const installed = await this.isInstalled(tool);
      await this.check(tool, installed);
      if (this.isClosing()) return;
      if (!installed) this.problems.set(tool, problem);
      appendLog(
        this.deps.db,
        installed ? { bot: "system", level: "info", message: `${name} was installed.` } : { bot: "system", level: "warn", kind: "warning", message: problem },
        this.deps.now(),
      );
    } catch (err) {
      // For example the Bot log can't be written. A check that is cut off by closing is fine.
      if (!this.isClosing()) console.error(`Looking for ${name} after its install went wrong:`, err);
    } finally {
      this.current = null;
    }
  }

  private async isInstalled(tool: ToolId): Promise<boolean> {
    for (const program of PARTS[tool].programs) {
      if ((await this.deps.findExecutable(program)) === null) return false;
    }
    return true;
  }

  /** Runs the usual checks, without a test prompt. One that was already going can have looked too early, so then they run again. */
  private async check(tool: ToolId, installed: boolean): Promise<void> {
    const sawIt = ({ checks }: EngineReport): boolean => !checks.some((c) => PARTS[tool].checks.includes(c.id) && c.missing === true);
    if (sawIt(await this.deps.engines.run({ deep: false })) !== installed && !this.isClosing()) await this.deps.engines.run({ deep: false });
  }
}
