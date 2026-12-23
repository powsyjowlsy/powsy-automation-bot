import { BOT_IDS, BOT_REGISTRY } from "@powsy/shared";
import type { ReactElement } from "react";
import { BotAvatar } from "../icons";
import { botLabel, STATE_WORD } from "../lib/botWords";
import type { BotControlsProps } from "./OfficeBotButtons";

/** The bots as rows: for small screens, and wherever the picture can't be drawn. */
export function OfficeBotList({ states, onOpen, always }: BotControlsProps & { readonly always: boolean }): ReactElement {
  return (
    <ul className={always ? "office-list office-list-always" : "office-list"}>
      {BOT_IDS.map((id) => (
        <li key={id}>
          <button
            type="button"
            className="office-list-row"
            aria-label={botLabel(id, states[id])}
            aria-haspopup="dialog"
            onClick={() => {
              onOpen(id);
            }}
          >
            <BotAvatar id={id} />
            <span className="office-list-name">
              <span>{BOT_REGISTRY[id].name}</span>
            </span>
            <span className="office-list-state">{STATE_WORD[states[id]]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
