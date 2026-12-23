import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api, VideoDetail } from "../src/api";
import { VideoDetailModal } from "../src/videos/VideoDetailModal";

const detail: VideoDetail = {
  video: {
    id: "v1",
    originalName: "clip.mp4",
    sha256: "d".repeat(64),
    storedPath: "C:/x/clip.mp4",
    audioPath: null,
    durationMs: 58_000,
    width: 1080,
    height: 1920,
    sizeBytes: 12_345_678,
    batchTag: null,
    status: "ready",
    createdAt: "2026-12-21T10:00:00.000Z",
    note: null,
    edit: null,
  },
  edits: [],
  transcript: { videoId: "v1", source: "antigravity-cli", language: "tl-en", text: "Grabe ang sarap nito", onScreen: "A bowl of noodles", createdAt: "2026-12-21T10:01:00.000Z" },
  captions: [{ videoId: "v1", platform: "tiktok", caption: "Sarap!", hashtags: ["#food"] }],
  posts: [{ id: "p1", videoId: "v1", platform: "tiktok", scheduledAtUtc: "2026-12-21T10:00:00.000Z", status: "ready", timezone: "Asia/Manila", localLabel: "Mon 18:00 after office", visibility: "scheduled", batchId: "b1" }],
};

function fakeApi(saveVideoNote = vi.fn((_id: string, note: string | null) => Promise.resolve(note))) {
  return { api: { fetchVideo: vi.fn(() => Promise.resolve(detail)), saveVideoNote } as unknown as Api, saveVideoNote };
}

describe("VideoDetailModal", () => {
  it("shows the transcript with its source, captions per platform and posts with slot labels", async () => {
    const { api } = fakeApi();
    render(<VideoDetailModal id="v1" api={api} onClosed={() => undefined} />);
    expect(await screen.findByText("Grabe ang sarap nito")).toBeTruthy();
    expect(screen.getByText(/Gemini watched and heard the video/)).toBeTruthy();
    expect(screen.getByText("A bowl of noodles")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy TikTok caption" })).toBeTruthy();
    expect(screen.getByText("Mon 18:00 after office")).toBeTruthy();
    expect(screen.getByText("Ready, set to schedule on the platform")).toBeTruthy();
  });

  it("puts the edited clip before the transcript", async () => {
    const { api } = fakeApi();
    render(<VideoDetailModal id="v1" api={api} onClosed={() => undefined} />);
    await screen.findByText("Grabe ang sarap nito");
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Edited clip", "Transcript", "Captions", "Posts", "Note"]);
  });

  it("counts live, blocks a 4001-character note and saves at 4000 (AC-13)", async () => {
    const { api, saveVideoNote } = fakeApi();
    render(<VideoDetailModal id="v1" api={api} onClosed={() => undefined} />);
    const note = await screen.findByLabelText("Your note");
    fireEvent.change(note, { target: { value: "a".repeat(4001) } });
    expect(screen.getByText("4,001 of 4,000 characters")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(screen.getByRole("alert").textContent).toContain("Remove 1 to save");
    expect(document.activeElement).toBe(note);
    expect(saveVideoNote).not.toHaveBeenCalled();
    fireEvent.change(note, { target: { value: "a".repeat(4000) } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => {
      expect(saveVideoNote).toHaveBeenCalledWith("v1", "a".repeat(4000));
    });
    expect(await screen.findByText("Note saved")).toBeTruthy();
  });
});
