import { BOT_IDS, type BotId, type BotState } from "@powsy/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { OfficeBotButtons } from "../src/office/OfficeBotButtons";

const states = Object.fromEntries(BOT_IDS.map((id) => [id, "idle"])) as Record<BotId, BotState>;

describe("OfficeBotButtons", () => {
  it("has one labelled button per bot, in pipeline order", () => {
    render(<OfficeBotButtons states={{ ...states, scheduler: "error" }} onOpen={vi.fn()} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.dataset["bot"])).toEqual([...BOT_IDS]);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Loader, Idle. Open Loader settings",
      "Video Editor, Idle, runs in phase 5. Open Video Editor settings",
      "RVS Revise, Idle, runs in phase 5. Open RVS Revise settings",
      "SEO Caption, Idle. Open SEO Caption settings",
      "Scheduler, Error. Open Scheduler settings",
      "Bot Manager, Idle. Open Bot Manager settings",
      "Posting, Idle. Open Posting settings",
    ]);
    expect(buttons[0]?.title).toBe("Loader");
    expect(buttons.every((b) => b.getAttribute("aria-haspopup") === "dialog")).toBe(true);
  });

  it("opens settings with Enter and with Space", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<OfficeBotButtons states={states} onOpen={onOpen} />);
    await user.tab();
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard(" ");
    expect(onOpen.mock.calls).toEqual([["loader"], ["editor"]]);
  });
});
