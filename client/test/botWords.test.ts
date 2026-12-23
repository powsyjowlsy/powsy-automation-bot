import { type BotState } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { botLabel, STATE_WORD } from "../src/lib/botWords";

describe("botLabel", () => {
  it("names the bot, its state and what pressing it does", () => {
    expect(botLabel("scheduler", "error")).toBe("Scheduler, Error. Open Scheduler settings");
  });

  it("uses the state word for every state", () => {
    const states: readonly BotState[] = ["idle", "working", "done", "warning", "error"];
    expect(states.map((s) => botLabel("loader", s))).toEqual(states.map((s) => `Loader, ${STATE_WORD[s]}. Open Loader settings`));
    expect(Object.values(STATE_WORD)).toEqual(["Idle", "Working", "Done", "Warning", "Error"]);
  });

});
