import {
  ClaudeHandoffPayloadSchema,
  PLATFORM_LABELS,
  type AffiliateConfig,
  type ClaudeHandoffPayload,
  type HandoffPost,
  type Platform,
  type PostingParams,
  type Visibility,
} from "@powsy/shared";
import { formatLocal } from "./zonedTime.js";

/*
 * Posting bot: builds the "Hand to Claude" package for Claude in Chrome. No AI call
 * and no randomness: the same posts always give the same text, so it can be tested
 * and diffed. The prompt keeps the person in charge of sign-ins, payments and
 * anything that publishes publicly.
 */

export interface HandoffItem {
  readonly platform: Platform;
  readonly filePath: string;
  readonly caption: string;
  readonly hashtags: readonly string[];
  readonly scheduledAtUtc: Date;
  readonly visibility: Visibility;
}

export interface HandoffInput {
  readonly generatedAt: Date;
  readonly timezone: string;
  readonly posting: PostingParams;
  /** Present only while Affiliate mode is on. */
  readonly affiliate: AffiliateConfig | null;
  readonly items: readonly HandoffItem[];
}

const VISIBILITY_STEP: Readonly<Record<Visibility, string>> = {
  scheduled: "Schedule it with the platform's own scheduler for the time shown.",
  draft: "Save it as a draft. Do not publish it.",
  public: "Fill everything in, then show me the finished post and wait for my OK before publishing.",
};

export const UPLOAD_CHECKLIST: readonly string[] = [
  "Each video uploaded is the file listed for that post.",
  "The caption and hashtags were pasted exactly, with nothing added.",
  "The date, time and time zone match the package.",
  "Affiliate posts show the disclosure and the platform's paid-partnership label.",
  "Every post you scheduled shows up in that platform's scheduled list.",
];

export function buildHandoff(input: HandoffInput): ClaudeHandoffPayload {
  const items = [...input.items].sort(
    (a, b) => a.scheduledAtUtc.getTime() - b.scheduledAtUtc.getTime() || a.platform.localeCompare(b.platform),
  );
  const disclosure = input.affiliate?.disclosureTag ?? null;
  const posts: HandoffPost[] = items.map((i) => ({
    platform: i.platform,
    filePath: i.filePath,
    caption: i.caption,
    hashtags: [...i.hashtags],
    scheduleAtLocal: formatLocal(i.scheduledAtUtc, input.timezone),
    visibility: i.visibility,
    disclosure,
  }));
  const checklist = input.posting.includeUploadChecklist ? [...UPLOAD_CHECKLIST] : [];

  const lines: string[] = [
    `Please upload ${posts.length} post${posts.length === 1 ? "" : "s"} to my social media accounts. All times are ${input.timezone}.`,
    "",
    "Ground rules:",
    "- Use only accounts I'm already signed in to. If a site asks me to sign in, verify, or solve a CAPTCHA, stop and ask me.",
    "- Never pay for anything, boost a post, or accept new terms. Stop and ask me instead.",
    "- Upload each file exactly as listed. Paste each caption and its hashtags exactly as written.",
    "- After each post, tell me what you did and on which platform.",
  ];
  if (disclosure !== null) {
    lines.push(`- These are affiliate posts: keep the disclosure ${disclosure} in the caption and also turn on the platform's paid partnership or branded content label.`);
  }
  posts.forEach((p, n) => {
    const account = input.posting.platforms[p.platform].accountLabel;
    lines.push(
      "",
      `Post ${n + 1} of ${posts.length}: ${PLATFORM_LABELS[p.platform]}${account !== null ? ` (account: ${account})` : ""}`,
      `File: ${p.filePath}`,
      `When: ${p.scheduleAtLocal} (${input.timezone})`,
      `What to do: ${VISIBILITY_STEP[p.visibility]}`,
      "Caption and hashtags, between the lines:",
      "-----",
      p.hashtags.length > 0 ? `${p.caption}\n\n${p.hashtags.join(" ")}` : p.caption,
      "-----",
    );
  });
  if (checklist.length > 0) lines.push("", "When you're done, check:", ...checklist.map((c) => `- ${c}`));

  return ClaudeHandoffPayloadSchema.parse({
    version: 1,
    generatedAt: input.generatedAt.toISOString(),
    timezone: input.timezone,
    posts,
    checklist,
    promptText: lines.join("\n"),
  });
}
