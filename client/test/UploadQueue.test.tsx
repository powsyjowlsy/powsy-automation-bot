import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { INTERRUPTED_MESSAGE } from "../src/lib/uploadErrors";
import { appStore } from "../src/store/useAppStore";
import { UploadQueue } from "../src/videos/UploadQueue";

describe("UploadQueue", () => {
  beforeEach(() => {
    appStore.setState({ uploads: [], openModal: { kind: "none" } });
  });

  it("shows nothing when there are no uploads", () => {
    const { container } = render(<UploadQueue />);
    expect(container.textContent).toBe("");
  });

  it("shows progress, success and each error inline next to its file", () => {
    appStore.setState({
      uploads: [
        { id: "u1", fileName: "a very long name for a clip that must wrap and never be cut.mp4", progress: 0.42, state: "uploading", error: null, videoId: null },
        { id: "u2", fileName: "done.mp4", progress: 1, state: "done", error: null, videoId: "v2" },
        { id: "u3", fileName: "dup.mp4", progress: 0, state: "failed", error: "This video is already loaded as clip.mp4.", videoId: "v0" },
        { id: "u4", fileName: "big.mp4", progress: 0.3, state: "failed", error: INTERRUPTED_MESSAGE, videoId: null },
      ],
    });
    render(<UploadQueue />);
    const rows = within(screen.getByRole("list", { name: "Uploads" })).getAllByRole("listitem");
    expect(within(rows[0] as HTMLElement).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(rows[0]?.textContent).toContain("Uploading 42%");
    expect(rows[1]?.textContent).toContain("Loaded");
    expect(rows[2]?.textContent).toContain("This video is already loaded as clip.mp4.");
    expect(rows[3]?.textContent).toContain("refused or interrupted");
    expect(rows[3]?.textContent).not.toContain("Loaded");
    fireEvent.click(within(rows[2] as HTMLElement).getByRole("button", { name: "Open the existing video" }));
    expect(appStore.getState().openModal).toEqual({ kind: "video", id: "v0" });
  });

  it("clears finished rows and keeps the rest", () => {
    appStore.setState({
      uploads: [
        { id: "u1", fileName: "a.mp4", progress: 1, state: "done", error: null, videoId: "v1" },
        { id: "u2", fileName: "b.mp4", progress: 0, state: "waiting", error: null, videoId: null },
      ],
    });
    render(<UploadQueue />);
    fireEvent.click(screen.getByRole("button", { name: "Clear finished uploads" }));
    expect(appStore.getState().uploads.map((u) => u.id)).toEqual(["u2"]);
  });
});
