import type { EditReview, VideoEdit } from "@powsy/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EditedClip } from "../src/videos/EditedClip";

const video = { id: "v 1", originalName: "clip.mp4" };

const review = (outcome: EditReview["outcome"], ...messages: string[]): EditReview => ({
  outcome,
  engine: null,
  problems: messages.map((message) => ({ code: "other", message })),
  change: null,
  at: "2026-12-21T10:00:00.000Z",
});

const edit = (over: Partial<VideoEdit> = {}): VideoEdit => ({
  id: "e1",
  attempt: 1,
  mode: "edit",
  state: "passed",
  outcome: "passed",
  batchId: "b1",
  error: null,
  sourceDurationMs: 58_000,
  durationMs: 41_000,
  width: 1080,
  height: 1920,
  sizeBytes: 12_582_912,
  cutCount: 3,
  cutMs: 4200,
  captionsBurned: true,
  notes: [],
  review: review("passed"),
  hasClip: true,
  createdAt: "2026-12-21T10:00:00.000Z",
  ...over,
});

const noClip = { hasClip: false, durationMs: null, width: null, height: null, sizeBytes: null, captionsBurned: false, review: null, outcome: null } as const;

function show(...edits: VideoEdit[]) {
  const view = render(<EditedClip video={video} edits={edits} clipUrl={(v, e) => `/clip/${v}/${e}`} />);
  const section = screen.getByRole("region", { name: "Edited clip" });
  return { ...view, section, player: () => section.querySelector("video") };
}

/** The text of one row in the facts grid. */
const fact = (name: string): string | null | undefined => screen.queryByText(name, { selector: "dt" })?.nextElementSibling?.textContent;

const items = (list: HTMLElement): (string | null)[] => within(list).getAllByRole("listitem").map((li) => li.textContent);

describe("EditedClip", () => {
  it("says when nothing has been edited yet", () => {
    const { player } = show();
    expect(screen.getByText("Not edited yet. The Video Editor makes a clip when the video runs.")).toBeTruthy();
    expect(player()).toBeNull();
  });

  it("plays a clip that passed, with what was changed", () => {
    const { player } = show(edit());
    const clip = screen.getByLabelText("Edited clip of clip.mp4");
    expect(clip).toBe(player());
    expect(clip.getAttribute("src")).toBe("/clip/v 1/e1");
    expect(clip.getAttribute("preload")).toBe("metadata");
    expect(clip.hasAttribute("controls")).toBe(true);
    expect(clip.hasAttribute("playsinline")).toBe(true);
    expect(screen.getByText("Passed review")).toBeTruthy();
    expect(fact("Length")).toBe("0:58 to 0:41");
    expect(fact("Cuts")).toBe("3 (4.2 s)");
    expect(fact("Size")).toBe("12 MB, 1080 by 1920");
    expect(fact("Captions")).toBe("On the video");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText("Earlier attempts")).toBeNull();
  });

  it("says None when no captions are on the video", () => {
    show(edit({ captionsBurned: false }));
    expect(fact("Captions")).toBe("None");
  });

  it.each<[string, Partial<VideoEdit>]>([
    ["Being edited", { ...noClip, state: "rendering" }],
    ["Waiting for review", { state: "reviewing", outcome: null, review: null }],
    ["Passed review", {}],
    ["Not reviewed", { outcome: "off", review: review("off") }],
    ["Needs a look", { state: "failed", outcome: "failed", review: review("failed", "The hook is weak.") }],
    ["Could not be reviewed", { state: "failed", outcome: "unreviewed", review: review("unreviewed") }],
    ["Sent back for another edit", { state: "failed", outcome: "revise", review: review("revise", "Cuts are choppy.") }],
    ["Edit failed", { ...noClip, state: "failed", error: "FFmpeg stopped." }],
  ])("words the state as %s", (word, over) => {
    show(edit(over));
    expect(screen.getByText(word)).toBeTruthy();
  });

  it("shows no player or facts while the clip is being made", () => {
    const { player } = show(edit({ ...noClip, state: "rendering" }));
    expect(player()).toBeNull();
    expect(fact("Length")).toBeUndefined();
  });

  it("lists the review's problems, then the notes", () => {
    show(edit({ state: "failed", outcome: "failed", review: review("failed", "The hook is weak.", "A word is cut off."), notes: ["This clip is almost silent."] }));
    expect(items(screen.getByRole("list"))).toEqual(["The hook is weak.", "A word is cut off.", "This clip is almost silent."]);
  });

  it("says why an edit failed", () => {
    const { player } = show(edit({ ...noClip, state: "failed", error: "FFmpeg stopped: bad file." }));
    expect(player()).toBeNull();
    expect(items(screen.getByRole("list"))).toEqual(["FFmpeg stopped: bad file."]);
  });

  it("has no player when editing is off", () => {
    const { player } = show(edit({ ...noClip, mode: "original", state: "passed", outcome: "off" }));
    expect(screen.getByText("Editing is off, so the original video is used.")).toBeTruthy();
    expect(player()).toBeNull();
    expect(fact("Length")).toBeUndefined();
  });

  it("still shows a review's problem on an original", () => {
    show(edit({ ...noClip, mode: "original", state: "failed", outcome: "failed", review: review("failed", "The picture is dark.") }));
    expect(screen.getByText("Needs a look")).toBeTruthy();
    expect(screen.getByText("The picture is dark.")).toBeTruthy();
  });

  it("lists earlier attempts with the reason or the first problem", () => {
    const { player } = show(
      edit({ id: "e3", attempt: 3 }),
      edit({ id: "e2", attempt: 2, ...noClip, state: "failed", error: "FFmpeg stopped.", batchId: "b0" }),
      edit({ id: "e1", state: "failed", outcome: "revise", review: review("revise", "Cuts are choppy.", "Second."), batchId: "b0" }),
      edit({ id: "e0", batchId: "b0" }),
    );
    expect(player()?.getAttribute("src")).toBe("/clip/v 1/e3");
    expect(screen.getByRole("heading", { name: "Earlier attempts" })).toBeTruthy();
    expect(items(screen.getByRole("list"))).toEqual([
      "Attempt 2: Edit failed. FFmpeg stopped.",
      "Attempt 1: Sent back for another edit. Cuts are choppy.",
      "Attempt 1: Passed review.",
    ]);
  });

  it("plays the earlier edit of the batch when the re-edit failed", () => {
    const { player } = show(
      edit({ id: "e2", attempt: 2, ...noClip, state: "failed", error: "FFmpeg stopped." }),
      edit({ state: "failed", outcome: "failed", review: review("failed", "Cuts are choppy."), notes: ["The re-edit failed, so this edit is used."] }),
    );
    expect(player()?.getAttribute("src")).toBe("/clip/v 1/e1");
    expect(screen.getByText("Needs a look")).toBeTruthy();
    expect(screen.getByText("Attempt 2: Edit failed. FFmpeg stopped.")).toBeTruthy();
  });

  it("does not fall back to another batch's clip when an edit failed", () => {
    const { player } = show(edit({ id: "e2", attempt: 2, ...noClip, state: "failed", error: "FFmpeg stopped.", batchId: "b2" }), edit());
    expect(player()).toBeNull();
    expect(screen.getByText("Edit failed")).toBeTruthy();
  });

  it("replaces the player with a message when the clip can't be played", () => {
    const { player } = show(edit());
    const clip = player();
    if (clip === null) throw new Error("no player");
    fireEvent.error(clip);
    expect(player()).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("This browser can't play the clip.");
    expect(fact("Length")).toBe("0:58 to 0:41");
  });
});
