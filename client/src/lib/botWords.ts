import { BOT_REGISTRY, type BotId, type BotState } from "@powsy/shared";

export const STATE_WORD: Readonly<Record<BotState, string>> = {
  idle: "Idle",
  working: "Working",
  done: "Done",
  warning: "Warning",
  error: "Error",
};

/** The accessible name of a control that opens a bot's settings. */
export function botLabel(id: BotId, state: BotState): string {
  const { name } = BOT_REGISTRY[id];
  return `${name}, ${STATE_WORD[state]}. Open ${name} settings`;
}
