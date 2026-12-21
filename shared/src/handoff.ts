import { z } from "zod";
import { VisibilitySchema } from "./bots.js";
import { PlatformSchema } from "./platforms.js";

export const HandoffPostSchema = z.object({
  platform: PlatformSchema,
  /** Absolute path of the finished clip on this computer. */
  filePath: z.string().min(1),
  caption: z.string().min(1).max(10_000),
  hashtags: z.array(z.string().regex(/^#\S+$/)).max(30),
  /** Local wall-clock time in the payload's time zone, "YYYY-MM-DD HH:mm". */
  scheduleAtLocal: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
  visibility: VisibilitySchema,
  disclosure: z.string().min(1).max(40).nullable(),
});
export type HandoffPost = z.infer<typeof HandoffPostSchema>;

/** The "Hand to Claude" package: what gets copied for Claude in Chrome to upload. */
export const ClaudeHandoffPayloadSchema = z.object({
  version: z.literal(1),
  generatedAt: z.iso.datetime(),
  timezone: z.string().min(1),
  posts: z.array(HandoffPostSchema).min(1),
  checklist: z.array(z.string().min(1)),
  /** The exact text copied to the clipboard. */
  promptText: z.string().min(1),
});
export type ClaudeHandoffPayload = z.infer<typeof ClaudeHandoffPayloadSchema>;
