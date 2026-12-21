import type { PipelineEvent } from "@powsy/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { BotLog, filterLog } from "../src/components/BotLog";
import { appStore } from "../src/store/useAppStore";

function ev(id: number, bot: PipelineEvent["bot"], message: string): PipelineEvent {
  return { id, at: "2026-12-21T10:00:00.000Z", bot, kind: "progress", level: "info", message, videoId: null };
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
    appStore.setState({ log: [], logStatus: "connecting" });
  });

  it("says what to do when there are no lines", () => {
    render(<BotLog />);
    expect(screen.getByText("No log lines yet.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Connecting");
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
