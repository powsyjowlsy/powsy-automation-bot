import { z } from "zod";
import { VisibilitySchema } from "./bots.js";
import { PlatformSchema } from "./platforms.js";

/** "ready" is stored by the server (posts table) but not set by any bot yet. */
export const PostStatusSchema = z.enum(["planned", "ready", "handed", "posted", "failed"]);
export type PostStatus = z.infer<typeof PostStatusSchema>;

export const ScheduledPostSchema = z.object({
  id: z.string().min(1),
  videoId: z.string().min(1),
  platform: PlatformSchema,
  scheduledAtUtc: z.iso.datetime(),
  timezone: z.string().min(1),
  /** Wall-clock label in the schedule's time zone, e.g. "Mon 18:00 after office". */
  localLabel: z.string().min(1).max(80),
  visibility: VisibilitySchema,
  caption: z.string().min(1).max(10_000),
  hashtags: z.array(z.string().regex(/^#\S+$/)).max(30),
  status: PostStatusSchema,
});
export type ScheduledPost = z.infer<typeof ScheduledPostSchema>;
