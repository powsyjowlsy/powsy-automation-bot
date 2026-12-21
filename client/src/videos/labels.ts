import type { TranscriptSource, VideoStatus, Visibility } from "@powsy/shared";
import type { StoredPost } from "../api";

export const VIDEO_STATUS_WORD: Readonly<Record<VideoStatus, string>> = {
  queued: "Waiting",
  processing: "Working",
  ready: "Ready",
  needs_review: "Needs review",
  failed: "Failed",
  posted: "Posted",
};

export const POST_STATUS_WORD: Readonly<Record<StoredPost["status"], string>> = {
  planned: "Planned",
  ready: "Ready",
  handed: "Handed to Claude",
  posted: "Posted",
  failed: "Failed",
};

/** Short form of what the handoff prompt tells Claude to do with each post. */
export const VISIBILITY_WORD: Readonly<Record<Visibility, string>> = {
  scheduled: "set to schedule on the platform",
  draft: "set to save as a draft",
  public: "set to publish after your OK",
};

export const TRANSCRIPT_SOURCE_WORD: Readonly<Record<TranscriptSource, string>> = {
  "antigravity-cli": "Gemini watched and heard the video.",
  "claude-frames": "Claude looked at still frames. It can't hear, so there are no spoken words.",
};
