import { BOT_IDS, BOT_REGISTRY, type BotId, type BotState } from "@powsy/shared";
import type { ReactElement } from "react";
import { botLabel } from "../lib/botWords";

export interface BotControlsProps {
  readonly states: Readonly<Record<BotId, BotState>>;
  readonly onOpen: (id: BotId) => void;
}

/** One see-through button over each bot. The office moves them as the bots move. */
export function OfficeBotButtons({ states, onOpen }: BotControlsProps): ReactElement {
  return (
    <>
      {BOT_IDS.map((id) => (
        <button
          key={id}
          type="button"
          className="office-bot-button"
          data-bot={id}
          aria-label={botLabel(id, states[id])}
          aria-haspopup="dialog"
          title={BOT_REGISTRY[id].name}
          onClick={() => {
            onOpen(id);
          }}
        />
      ))}
    </>
  );
}
