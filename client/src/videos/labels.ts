import type { TranscriptSource, VideoStatus } from "@powsy/shared";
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

export const TRANSCRIPT_SOURCE_WORD: Readonly<Record<TranscriptSource, string>> = {
  "antigravity-cli": "Gemini watched and heard the video.",
  "claude-frames": "Claude looked at still frames. It can't hear, so there are no spoken words.",
};
