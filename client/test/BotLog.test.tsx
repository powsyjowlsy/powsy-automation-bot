import type { PipelineEvent } from "@powsy/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { BotLog, filterLog } from "../src/components/BotLog";
import { appStore } from "../src/store/useAppStore";
import { makeBatch } from "./batchFixtures";

function ev(id: number, bot: PipelineEvent["bot"], message: string): PipelineEvent {
  return { id, at: "2026-12-21T10:00:00.000Z", bot, kind: "progress", level: "info", message, videoId: null };
}

function liveRegion(text: string): Element {
  const region = screen.getByText(text).closest('[role="status"]');
  if (region === null) throw new Error(`"${text}" is not in a live region`);
  return region;
}

describe("filterLog", () => {
  it("shows every line when no source is picked", () => {
    const log = [ev(1, "seo", "a"), ev(2, "system", "b")];
    expect(filterLog(log, new Set())).toBe(log);
    expect(filterLog(log, new Set(["system"])).map((e) => e.id)).toEqual([2]);
  });
});

describe("BotLog", () => {
  beforeEach(() => {
    appStore.setState({ log: [], logStatus: "connecting", batch: null });
  });

  it("says what to do when there are no lines", () => {
    render(<BotLog />);
    expect(screen.getByText("No log lines yet.")).toBeTruthy();
    expect(liveRegion("Connecting").className).toBe("log-connection");
    expect(liveRegion("Connecting").textContent).toBe("Connecting");
    expect(liveRegion("Live updates paused").className).toBe("log-status");
  });

  it("shows an avatar in each bot chip, but not in All or System", () => {
    render(<BotLog />);
    const chips = within(screen.getByRole("group", { name: "Show lines from" })).getAllByRole("button");
    expect(chips.map((chip) => [chip.textContent, chip.querySelector("svg.bot-avatar")?.classList[1] ?? null])).toEqual([
      ["All", null],
      ["Loader", "bot-avatar-loader"],
      ["Video Editor", "bot-avatar-editor"],
      ["RVS Revise", "bot-avatar-rvs"],
      ["SEO Caption", "bot-avatar-seo"],
      ["Scheduler", "bot-avatar-scheduler"],
      ["Bot Manager", "bot-avatar-manager"],
      ["Posting", "bot-avatar-posting"],
      ["System", null],
    ]);
  });

  it("ends with the Bot Manager's status: all ok when nothing is wrong", () => {
    appStore.setState({ logStatus: "live" });
    render(<BotLog />);
    expect(liveRegion("All ok").tagName).toBe("FOOTER");
    expect(liveRegion("All ok").textContent).toBe("All ok");
  });

  it("ends with the Bot Manager's status: names a failed bot", () => {
    appStore.setState({ log: [{ ...ev(1, "scheduler", "no slot"), kind: "failed", level: "error" }], logStatus: "live", batch: makeBatch({ state: "failed", stage: "scheduler" }) });
    render(<BotLog />);
    expect(liveRegion("Scheduler failed").textContent).toBe("Scheduler failed");
    expect(screen.queryByText("All ok")).toBeNull();
  });

  it("filters by bot with toggle chips", () => {
    appStore.setState({ log: [ev(1, "seo", "captions written"), ev(2, "loader", "clip loaded")], logStatus: "live" });
    render(<BotLog />);
    const lines = screen.getByRole("log");
    expect(within(lines).getAllByRole("listitem")).toHaveLength(2);
    const chips = screen.getByRole("group", { name: "Show lines from" });
    fireEvent.click(within(chips).getByRole("button", { name: "SEO Caption" }));
    expect(within(chips).getByRole("button", { name: "SEO Caption" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(chips).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("false");
    expect(within(screen.getByRole("log")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("captions written")]);
    fireEvent.click(within(chips).getByRole("button", { name: "All" }));
    expect(within(screen.getByRole("log")).getAllByRole("listitem")).toHaveLength(2);
  });
});
