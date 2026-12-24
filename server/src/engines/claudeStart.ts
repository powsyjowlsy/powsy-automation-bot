import { mkdir } from "node:fs/promises";
import { childEnv, type ChildEnv } from "../proc/run.js";

/*
 * The one way the app starts Claude. Every start, for status, sign-in, sign-out or work,
 * gets the app's own folder, so the user's normal Claude sign-in is never used or changed.
 * `runProcess` refuses a Claude start without it.
 */

export interface ClaudeStart {
  /** Full path of the program. */
  readonly command: string;
  /** Cleaned variables that point Claude at `folder`. */
  readonly env: ChildEnv;
  /** The app's own Claude folder. */
  readonly folder: string;
}

/** What starting Claude needs, or null when Claude Code is not installed. */
export type ClaudeStarter = () => Promise<ClaudeStart | null>;

export interface ClaudeStarterDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly folder: string;
  readonly findExecutable: (name: string) => Promise<string | null>;
}

export function createClaudeStarter(deps: ClaudeStarterDeps): ClaudeStarter {
  return async () => {
    const command = await deps.findExecutable("claude");
    if (command === null) return null;
    try {
      await mkdir(deps.folder, { recursive: true, mode: 0o700 });
    } catch (err) {
      throw new Error("The app's own folder for Claude could not be made. Check that the data folder can be written to.", { cause: err });
    }
    return { command, env: childEnv(deps.env, deps.folder), folder: deps.folder };
  };
}
