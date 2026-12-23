import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BatchPanel } from "../src/batch/BatchPanel";
import { appStore } from "../src/store/useAppStore";
import { finding, makeBatch } from "./batchFixtures";

const runBatch = vi.fn(() => Promise.resolve());
const continueBatch = vi.fn(() => Promise.resolve());

describe("BatchPanel", () => {
  beforeEach(() => {
    runBatch.mockClear();
    continueBatch.mockClear();
    appStore.setState({ batch: null, batchLoaded: true, batchError: null, batchBusy: false, selectedVideoIds: [], videos: [], runBatch, continueBatch });
  });

  it("has an empty state and a disabled Run selected when nothing is ticked (EC-007)", () => {
    render(<BatchPanel />);
    expect(screen.getByText("No batches yet.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Run selected" }).disabled).toBe(true);
  });

  it("says what a video usually costs", () => {
    render(<BatchPanel />);
    expect(screen.getByText(/A video usually takes 3 AI calls: Gemini watches it \(about 1 to 3 minutes for a one-minute clip\), Claude reviews the edit, and Claude writes the captions\./)).toBeTruthy();
  });

  it("runs only the ticked videos", () => {
    appStore.setState({ selectedVideoIds: ["v1", "v2"] });
    render(<BatchPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Run 2 selected" }));
    expect(runBatch).toHaveBeenCalledWith(["v1", "v2"]);
  });

  it("Run everything sends no ids", () => {
    render(<BatchPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Run everything" }));
    expect(runBatch).toHaveBeenCalledWith();
  });

  it("shows the server's refusal inline (AC-5)", () => {
    appStore.setState({ batchError: "No videos are waiting. Drop some videos in first." });
    render(<BatchPanel />);
    expect(screen.getByRole("alert").textContent).toBe("No videos are waiting. Drop some videos in first.");
  });

  it("shows the stage track and AI calls used (FR-040)", () => {
    appStore.setState({ batch: makeBatch({ stage: "scheduler", cliCallsUsed: 2 }) });
    render(<BatchPanel />);
    const stages = within(screen.getByRole("list", { name: "Batch stages" })).getAllByRole("listitem");
    expect(stages.map((s) => s.textContent)).toEqual(["LoaderDone", "Video EditorDone", "RVS ReviseDone", "SEO CaptionDone", "SchedulerRunning", "Bot ManagerNot started", "FinishedNot started"]);
    expect(stages[4]?.getAttribute("aria-current")).toBe("step");
    expect(screen.getByRole("meter", { name: "AI calls used" }).getAttribute("aria-valuetext")).toBe("2 of 40");
    expect(screen.queryByRole("button", { name: /Continue/ })).toBeNull();
  });

  it("shows Continue only while waiting, and it calls the store (AC-6)", () => {
    appStore.setState({ batch: makeBatch({ state: "waiting", stage: "seo", executionMode: "step-by-step" }) });
    render(<BatchPanel />);
    expect(screen.getByText("Step-by-step mode: RVS Revise is done. Press Continue to start SEO Caption.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue to SEO Caption" }));
    expect(continueBatch).toHaveBeenCalledTimes(1);
  });

  it("shows why a failed batch stopped (EC-006)", () => {
    appStore.setState({ batch: makeBatch({ state: "failed", note: "The AI call budget ran out." }) });
    render(<BatchPanel />);
    expect(screen.getByText("The AI call budget ran out.")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Batch stages" })).getAllByRole("listitem")[3]?.textContent).toBe("SEO CaptionStopped");
  });

  it("keeps Hand to Claude closed when the audit has a blocking finding (AC-10)", () => {
    appStore.setState({
      batch: makeBatch({ state: "done", stage: "finished", audit: { batchId: "b1", at: "2026-12-21T10:05:00.000Z", ok: false, findings: [finding("blocking", "TikTok caption is missing.")], cliCallsUsed: 2, cliCallsBudget: 40 } }),
    });
    render(<BatchPanel />);
    expect(screen.getByText(/Blocking:/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Hand to Claude" })).toBeNull();
    expect(screen.getByText("Hand to Claude opens once the blocking problems are fixed and the batch runs again.")).toBeTruthy();
  });
});
