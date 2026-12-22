import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../src/api";
import { HandoffView } from "../src/batch/HandoffView";
import { payload } from "./batchFixtures";

function fakeApi(over: Partial<Record<"fetchHandoff" | "markHanded", unknown>> = {}) {
  const fetchHandoff = vi.fn(() => Promise.resolve(payload));
  const markHanded = vi.fn(() => Promise.resolve(2));
  return { api: { fetchHandoff, markHanded, ...over } as unknown as Api, fetchHandoff, markHanded };
}

describe("HandoffView", () => {
  it("shows the prompt, each caption with its own Copy, and the checklist (AC-9)", async () => {
    const { api } = fakeApi();
    render(<HandoffView batchId="b1" api={api} />);
    expect(await screen.findByLabelText("Prompt for Claude in Chrome")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy TikTok caption for 2026-12-21 18:00" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy YouTube Shorts caption for 2026-12-22 12:00" })).toBeTruthy();
    expect(screen.getByText((_, el) => el?.className === "handoff-caption" && el.textContent === "Sarap!\n\n#food #ph")).toBeTruthy();
    expect(screen.getByText("Each video uploaded is the file listed for that post.")).toBeTruthy();
  });

  it("copies the exact caption and hashtags", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { api } = fakeApi();
    render(<HandoffView batchId="b1" api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy TikTok caption for 2026-12-21 18:00" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("Sarap!\n\n#food #ph");
    });
  });

  it("marks as handed only on the second press and shows the count (FR-052)", async () => {
    const { api, markHanded } = fakeApi();
    render(<HandoffView batchId="b1" api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Mark as handed" }));
    expect(markHanded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Press again to mark 2 posts" }));
    expect(markHanded).toHaveBeenCalledWith("b1");
    const result = await screen.findByRole("status");
    expect(result.textContent).toBe("Marked 2 posts as handed to Claude.");
    await waitFor(() => {
      expect(document.activeElement).toBe(result);
    });
    expect(screen.queryByRole("button", { name: "Mark as handed" })).toBeNull();
  });

  it("treats a 409 as nothing left to hand over, not as a failure", async () => {
    const { api } = fakeApi({ fetchHandoff: vi.fn(() => Promise.reject(new ApiError("Nothing is left to post from this batch.", 409))) });
    render(<HandoffView batchId="b1" api={api} />);
    expect(await screen.findByText("Nothing is left to post from this batch.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows other failures inline with Try again", async () => {
    const fetchHandoff = vi.fn().mockRejectedValueOnce(new ApiError("Can't reach the Powsy server. Is it still running?", 0)).mockResolvedValueOnce(payload);
    const { api } = fakeApi({ fetchHandoff });
    render(<HandoffView batchId="b1" api={api} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Can't reach the Powsy server.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Prompt for Claude in Chrome")).toBeTruthy();
    expect(fetchHandoff).toHaveBeenCalledTimes(2);
  });
});
