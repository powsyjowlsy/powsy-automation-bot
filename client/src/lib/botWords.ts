import { BOT_REGISTRY, type BotId, type BotState } from "@powsy/shared";

export const STATE_WORD: Readonly<Record<BotState, string>> = {
  idle: "Idle",
  working: "Working",
  done: "Done",
  warning: "Warning",
  error: "Error",
};

/** Bots that arrive in phase 5; until then they pass clips through. */
export const PHASE_5_BOTS: ReadonlySet<BotId> = new Set<BotId>(["editor", "rvs"]);

/** The accessible name of a control that opens a bot's settings. */
export function botLabel(id: BotId, state: BotState): string {
  const { name } = BOT_REGISTRY[id];
  const later = PHASE_5_BOTS.has(id) ? ", runs in phase 5" : "";
  return `${name}, ${STATE_WORD[state]}${later}. Open ${name} settings`;
}
