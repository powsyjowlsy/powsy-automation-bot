import { BOT_IDS, type BotState } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { botLabel, PHASE_5_BOTS, STATE_WORD } from "../src/lib/botWords";

describe("botLabel", () => {
  it("names the bot, its state and what pressing it does", () => {
    expect(botLabel("scheduler", "error")).toBe("Scheduler, Error. Open Scheduler settings");
  });

  it("says that the editor and the reviser run in phase 5", () => {
    expect(botLabel("editor", "idle")).toBe("Video Editor, Idle, runs in phase 5. Open Video Editor settings");
    expect(botLabel("rvs", "done")).toBe("RVS Revise, Done, runs in phase 5. Open RVS Revise settings");
  });

  it("uses the state word for every state", () => {
    const states: readonly BotState[] = ["idle", "working", "done", "warning", "error"];
    expect(states.map((s) => botLabel("loader", s))).toEqual(states.map((s) => `Loader, ${STATE_WORD[s]}. Open Loader settings`));
    expect(Object.values(STATE_WORD)).toEqual(["Idle", "Working", "Done", "Warning", "Error"]);
  });

  it("adds the phase 5 words to those two bots only", () => {
    expect(BOT_IDS.filter((id) => botLabel(id, "idle").includes("runs in phase 5"))).toEqual(["editor", "rvs"]);
    expect([...PHASE_5_BOTS]).toEqual(["editor", "rvs"]);
  });
});
