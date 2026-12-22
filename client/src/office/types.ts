// The shapes of the office simulation.
import type { BotId, BotState } from "@powsy/shared";
import type { Tile } from "./map";

export type OfficeMode = "lounge" | "walking" | "desk";

export interface Bubble {
  readonly kind: "say" | "think" | "done" | "warning" | "error";
  readonly text: string;
  readonly untilMs: number;
}

export interface OfficeBot {
  readonly id: BotId;
  readonly tile: Tile;
  readonly next: Tile | null;
  readonly progress: number; // 0..1 towards next
  readonly path: readonly Tile[];
  readonly mode: OfficeMode;
  readonly state: BotState;
  readonly spot: string | null;
  readonly stayUntilMs: number;
  readonly doneAtMs: number | null;
  readonly doneDot: boolean;
  readonly bubble: Bubble | null;
  readonly lastLine: string | null;
}

export interface PendingLine {
  readonly botId: BotId;
  readonly text: string;
  readonly atMs: number;
}

export interface OfficeSim {
  readonly bots: readonly OfficeBot[];
  readonly rngState: number;
  readonly nowMs: number;
  readonly nextSoloMs: number;
  readonly nextPairMs: number;
  readonly pending: readonly PendingLine[];
  readonly batchKey: string | null;
  readonly loadedAtMs: number;
  readonly dragWasActive: boolean;
  readonly loaderReturnAtMs: number | null;
}

export interface SimInput {
  readonly nowMs: number; // wall clock, Date.now() in the app, a fake clock in tests
  readonly states: Readonly<Record<BotId, BotState>>;
  readonly batchKey: string | null;
  readonly batchCreatedMs: number | null; // Date.parse(batch.createdAt), or null with no batch
  readonly dragActive: boolean;
  readonly reducedMotion: boolean;
}
