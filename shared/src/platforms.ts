import { z } from "zod";

export const PLATFORMS = ["tiktok", "facebook", "instagram", "youtube"] as const;
export const PlatformSchema = z.enum(PLATFORMS);
export type Platform = z.infer<typeof PlatformSchema>;

export const PLATFORM_LABELS: Readonly<Record<Platform, string>> = {
  tiktok: "TikTok",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube Shorts",
};

/** Builds an object schema with exactly one entry per platform. */
export function perPlatform<T extends z.ZodType>(value: T) {
  return z.strictObject({ tiktok: value, facebook: value, instagram: value, youtube: value });
}
