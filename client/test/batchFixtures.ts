import type { AuditFinding, Batch, ClaudeHandoffPayload } from "@powsy/shared";

export function makeBatch(over: Partial<Batch> = {}): Batch {
  return {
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
    updatedAt: "2026-12-21T10:01:00.000Z",
    ...over,
  };
}

export const finding = (severity: AuditFinding["severity"], message: string, over: Partial<AuditFinding> = {}): AuditFinding => ({
  severity,
  check: "checkCaptions",
  message,
  videoId: null,
  platform: null,
  ...over,
});

export const payload: ClaudeHandoffPayload = {
  version: 1,
  generatedAt: "2026-12-21T10:05:00.000Z",
  timezone: "Asia/Manila",
  posts: [
    { platform: "tiktok", filePath: "C:/powsy/clip.mp4", caption: "Sarap!", hashtags: ["#food", "#ph"], scheduleAtLocal: "2026-12-21 18:00", visibility: "scheduled", disclosure: null },
    { platform: "youtube", filePath: "C:/powsy/clip.mp4", caption: "Grabe", hashtags: [], scheduleAtLocal: "2026-12-22 12:00", visibility: "draft", disclosure: null },
  ],
  checklist: ["Each video uploaded is the file listed for that post."],
  promptText: "Please upload 2 posts to my social media accounts.",
};
