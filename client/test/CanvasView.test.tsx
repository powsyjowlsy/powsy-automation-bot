import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "../src/store/useAppStore";
import { CanvasView } from "../src/views/CanvasView";

const descriptor = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientWidth");

describe("CanvasView", () => {
  beforeAll(() => {
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { get: () => 1000, configurable: true });
  });
  afterAll(() => {
    if (descriptor) Object.defineProperty(window.HTMLElement.prototype, "clientWidth", descriptor);
  });
  beforeEach(() => {
    appStore.setState({ log: [], batch: null, openModal: { kind: "none" } });
  });

  it("shows the 7 bots in pipeline order, all idle with no batch", async () => {
    render(<CanvasView />);
    const canvas = await screen.findByLabelText("Bot pipeline, in order");
    const buttons = within(canvas).getAllByRole("button");
    expect(buttons.map((b) => b.querySelector(".bot-node-name")?.textContent)).toEqual([
      "Loader",
      "Video Editor",
      "RVS Revise",
      "SEO Caption",
      "Scheduler",
      "Bot Manager",
      "Posting",
    ]);
    expect(buttons.every((b) => b.textContent.includes("Idle"))).toBe(true);
    const usesAi = buttons.filter((b) => b.textContent.includes("Uses AI")).map((b) => b.querySelector(".bot-node-name")?.textContent);
    expect(usesAi).toEqual(["RVS Revise", "SEO Caption"]);
    const phase5 = buttons.filter((b) => b.textContent.includes("phase 5")).map((b) => b.querySelector(".bot-node-name")?.textContent);
    expect(phase5).toEqual(["Video Editor", "RVS Revise"]);
  });

  it("shows live states from the current batch's events", async () => {
    appStore.setState({
      batch: {
        id: "b1",
        state: "running",
        stage: "seo",
        executionMode: "run-all",
        affiliateMode: false,
        videoIds: ["v1"],
        cliCallsUsed: 1,
        cliCallsBudget: 40,
        audit: null,
        note: null,
        createdAt: "2026-12-21T10:00:00.000Z",
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
      log: [
        { id: 1, at: "2026-12-21T10:00:01.000Z", bot: "loader", kind: "done", level: "info", message: "ok", videoId: "v1" },
        { id: 2, at: "2026-12-21T10:00:02.000Z", bot: "seo", kind: "started", level: "info", message: "go", videoId: "v1" },
      ],
    });
    render(<CanvasView />);
    expect((await screen.findByRole("button", { name: /Loader/ })).textContent).toContain("Done");
    expect(screen.getByRole("button", { name: /SEO Caption/ }).textContent).toContain("Working");
  });

  it("opens the bot's settings with Enter", async () => {
    const user = userEvent.setup();
    render(<CanvasView />);
    const posting = await screen.findByRole("button", { name: /Posting/ });
    posting.focus();
    await user.keyboard("{Enter}");
    expect(appStore.getState().openModal).toEqual({ kind: "bot", id: "posting" });
  });
});
