import type { LogLevel, LogSource } from "@powsy/shared";
import type { StoredKind } from "../db/botLog.js";
import type { AccountMonitor } from "../engines/detect.js";
import type { EngineCallDeps } from "../engines/engineCalls.js";
import type { FontStore } from "../fonts/store.js";
import { MediaError } from "../media/probe.js";

/* What the code of every stage works with. */

export interface PipelineDeps extends EngineCallDeps {
  readonly dataDir: string;
  readonly fileExists: (file: string) => Promise<boolean>;
  readonly engines: AccountMonitor;
  /** The fonts captions can be drawn in. */
  readonly fonts: Pick<FontStore, "forCaptions">;
}

/** Writes a Bot log line. `kind` null writes a note: a line that changes no bot's state. */
export type StageLog = (bot: LogSource, level: LogLevel, kind: StoredKind | null, message: string, videoId?: string | null) => void;

/** Path of a program the pipeline needs, such as ffmpeg. */
export async function toolPath(deps: Pick<PipelineDeps, "findExecutable">, name: string): Promise<string> {
  const found = await deps.findExecutable(name);
  if (found === null) throw new MediaError(`${name} is not installed. See the AI Engines card.`);
  return found;
}
