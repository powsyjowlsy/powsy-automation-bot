import { z } from "zod";
import { DEFAULT_ENGINE, EngineIdSchema } from "./engines.js";
import { perPlatform } from "./platforms.js";

/*
 * Parameter contracts for the 7 bots in the brief. Every schema is strict: unknown
 * keys are rejected, so a typo in a saved setting is reported instead of ignored.
 * The server validates on every save; the client uses the same schemas to show
 * inline errors in each bot's panel.
 */

const TIME_HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/** A folder name, or nested names, inside the app's data folder. No `..`, no absolute paths. */
const RELATIVE_DIR = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
/** Passed to a CLI as a separate argument; must not look like a flag. */
const MODEL_HINT = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/* ---------- 1. Loader ---------- */

export const VIDEO_FORMATS = [".mp4", ".mov", ".webm"] as const;
export const VideoFormatSchema = z.enum(VIDEO_FORMATS);

export const LoaderParamsSchema = z.strictObject({
  acceptedFormats: z
    .array(VideoFormatSchema)
    .min(1, "Pick at least one format.")
    .refine((a) => new Set(a).size === a.length, "Each format can only be listed once."),
  stagingDir: z
    .string()
    .trim()
    .max(120)
    .regex(RELATIVE_DIR, "Use a folder name inside the app's data folder, like staging or batches/week1."),
  /**
   * Extract a 16 kHz mono WAV with FFmpeg. Gemini is sent the whole video; the WAV is
   * the smaller file it gets instead when it can't read the video itself.
   */
  autoExtractAudio: z.boolean(),
  batchTag: z.string().trim().min(1).max(60).nullable(),
});
export type LoaderParams = z.infer<typeof LoaderParamsSchema>;

/* ---------- 2. Video Editor (FFmpeg, no AI) ---------- */

const evenPixels = z
  .number()
  .int()
  .min(144)
  .max(4096)
  .refine((n) => n % 2 === 0, "Must be an even number of pixels.");

export const CaptionStyleSchema = z.enum(["clean", "bold", "boxed", "yellow", "card", "soft"]);
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>;
export const CaptionSizeSchema = z.enum(["small", "medium", "large"]);
export type CaptionSize = z.infer<typeof CaptionSizeSchema>;
export const CaptionPositionSchema = z.enum(["low", "middle"]);
export type CaptionPosition = z.infer<typeof CaptionPositionSchema>;
export const CaptionAnimationSchema = z.enum(["none", "fade", "pop", "slide"]);
export type CaptionAnimation = z.infer<typeof CaptionAnimationSchema>;
/** Any well-formed id is accepted: a font that is gone must not stop the settings from loading. */
export const FontIdSchema = z.string().regex(/^[a-z0-9-]{1,40}$/, "Pick a font from the list.");

export const EditorParamsSchema = z.strictObject({
  /** Off means pass-through: the clip goes on unchanged. */
  enabled: z.boolean(),
  resolution: z.strictObject({ width: evenPixels, height: evenPixels }),
  fps: z.union([z.literal(30), z.literal(60)]),
  trimSilence: z.strictObject({
    enabled: z.boolean(),
    noiseDb: z.number().min(-80).max(-10),
    minDurationSec: z.number().min(0.1).max(5),
  }),
  normalizeLoudness: z.strictObject({
    enabled: z.boolean(),
    targetLufs: z.number().min(-30).max(-5),
  }),
  /** Absolute path to a PNG, JPEG or WebP on this computer. Checked for existence when the bot runs. */
  watermarkPath: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .regex(/\.(?:png|jpe?g|webp)$/i, "Use a .png, .jpg or .webp image.")
    .nullable(),
  burnCaptions: z.strictObject({
    enabled: z.boolean(),
    stylePreset: CaptionStyleSchema,
    // Settings saved before these existed load with the defaults.
    size: CaptionSizeSchema.default("medium"),
    position: CaptionPositionSchema.default("low"),
    font: FontIdSchema.default("montserrat"),
    animation: CaptionAnimationSchema.default("none"),
  }),
});
export type EditorParams = z.infer<typeof EditorParamsSchema>;

/* ---------- 3. RVS Revise ---------- */

export const RvsParamsSchema = z
  .strictObject({
    enabled: z.boolean(),
    assignedEngine: EngineIdSchema,
    strictness: z.enum(["advisory", "blocking"]),
    minDurationSec: z.number().min(1).max(600),
    maxDurationSec: z.number().min(1).max(600),
    checkHookFirst3Sec: z.boolean(),
    /** Circuit breaker for edit, review, re-edit loops. */
    maxRevisionLoops: z.number().int().min(0).max(3),
  })
  .refine((p) => p.minDurationSec < p.maxDurationSec, {
    error: "Shortest length must be less than longest length.",
    path: ["maxDurationSec"],
  });
export type RvsParams = z.infer<typeof RvsParamsSchema>;

/* ---------- 4. SEO Caption ---------- */

export const CaptionLanguageSchema = z.enum(["auto", "en", "tl"]);

const PlatformCapSchema = z.strictObject({
  maxChars: z.number().int().min(50).max(10_000),
  maxHashtags: z.number().int().min(0).max(30),
});

export const AffiliateConfigSchema = z
  .strictObject({
    productName: z.string().trim().max(120),
    /** A referral code, or an https link. */
    affiliateUrlOrCode: z.string().trim().max(500),
    disclosureTag: z.string().trim().min(1, "A disclosure tag is required, like #ad.").max(40),
    ctaStyle: z.enum(["soft", "direct"]),
  })
  .refine((a) => !/^https?:/i.test(a.affiliateUrlOrCode) || /^https:\/\/[^\s]+$/i.test(a.affiliateUrlOrCode), {
    error: "Links must start with https:// and contain no spaces.",
    path: ["affiliateUrlOrCode"],
  });
export type AffiliateConfig = z.infer<typeof AffiliateConfigSchema>;

export const SeoParamsSchema = z.strictObject({
  assignedEngine: EngineIdSchema,
  /** Optional model name passed to the CLI's model flag. */
  modelHint: z.string().trim().max(80).regex(MODEL_HINT, "Letters, numbers, dot, dash, colon or underscore only.").nullable(),
  /** Caption language. "auto" follows the spoken language, Taglish included. */
  language: CaptionLanguageSchema,
  /** Rule chips: niche, tone, hooks, CTA, banned words. */
  customRules: z.array(z.string().trim().min(1).max(200)).max(30),
  platformCaps: perPlatform(PlatformCapSchema),
  /** Used only while Affiliate mode is on. */
  affiliate: AffiliateConfigSchema,
});
export type SeoParams = z.infer<typeof SeoParamsSchema>;

/* ---------- 5. Scheduler ---------- */

export const WeekdaySchema = z.literal([0, 1, 2, 3, 4, 5, 6]);
export type Weekday = z.infer<typeof WeekdaySchema>;

/** Sunday is 0, matching Date#getDay. */
export const DAY_PRESETS: Readonly<Record<"every-day" | "weekdays" | "mon-wed-fri", readonly Weekday[]>> = {
  "every-day": [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  "mon-wed-fri": [1, 3, 5],
};

export const DailySlotSchema = z.strictObject({
  time: z.string().regex(TIME_HHMM, "Use 24-hour time, like 18:00."),
  label: z.string().trim().min(1).max(40),
});
export type DailySlot = z.infer<typeof DailySlotSchema>;

export const SchedulerParamsSchema = z.strictObject({
  timezone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "Unknown time zone. Use a name like Asia/Manila."),
  dailySlots: z
    .array(DailySlotSchema)
    .min(1, "Add at least one time slot.")
    .max(12)
    .refine((s) => new Set(s.map((x) => x.time)).size === s.length, "Two slots have the same time."),
  activeDays: z
    .array(WeekdaySchema)
    .min(1, "Pick at least one day.")
    .refine((a) => new Set(a).size === a.length, "Each day can only be listed once."),
  maxPostsPerDay: z.number().int().min(1).max(24),
  platformStaggerMinutes: z.number().int().min(0).max(240),
  collisionStrategy: z.enum(["next-open", "manual"]),
});
export type SchedulerParams = z.infer<typeof SchedulerParamsSchema>;

/* ---------- 6. Bot Manager ---------- */

export const ManagerParamsSchema = z.strictObject({
  executionMode: z.enum(["run-all", "step-by-step"]),
  checks: z.strictObject({
    checkCaptions: z.boolean(),
    checkTimes: z.boolean(),
    checkDuplicateCopy: z.boolean(),
    checkAffiliateDisclosure: z.boolean(),
    checkFilesExist: z.boolean(),
  }),
  /** Warn when, say, 3 posts a day are set but only 1 video is queued. */
  warnOnSlotVideoMismatch: z.boolean(),
  maxRetriesPerBot: z.number().int().min(0).max(5),
  /** Quota guard: AI CLI calls allowed per batch, across both engines. */
  maxCliCallsPerBatch: z.number().int().min(1).max(500),
});
export type ManagerParams = z.infer<typeof ManagerParamsSchema>;

/* ---------- 7. Posting ---------- */

export const VisibilitySchema = z.enum(["draft", "scheduled", "public"]);
export type Visibility = z.infer<typeof VisibilitySchema>;

export const PostingParamsSchema = z
  .strictObject({
    platforms: perPlatform(
      z.strictObject({
        enabled: z.boolean(),
        accountLabel: z.string().trim().min(1).max(60).nullable(),
      }),
    ),
    defaultVisibility: VisibilitySchema,
    /** playwright-mcp is a future adapter and can't be picked yet. */
    deliveryMode: z.enum(["hand-to-claude", "playwright-mcp"]),
    includeUploadChecklist: z.boolean(),
  })
  .refine((p) => Object.values(p.platforms).some((x) => x.enabled), {
    error: "Turn on at least one platform.",
    path: ["platforms"],
  })
  .refine((p) => p.deliveryMode === "hand-to-claude", {
    error: "Playwright posting isn't built yet. Use Hand to Claude.",
    path: ["deliveryMode"],
  });
export type PostingParams = z.infer<typeof PostingParamsSchema>;

/* ---------- Defaults ---------- */

export const DEFAULT_LOADER: LoaderParams = {
  acceptedFormats: [".mp4", ".mov", ".webm"],
  stagingDir: "staging",
  autoExtractAudio: true,
  batchTag: null,
};

export const DEFAULT_EDITOR: EditorParams = {
  enabled: true,
  resolution: { width: 1080, height: 1920 },
  fps: 30,
  trimSilence: { enabled: true, noiseDb: -35, minDurationSec: 0.6 },
  normalizeLoudness: { enabled: true, targetLufs: -14 },
  watermarkPath: null,
  // Off by default: burned captions need a transcript, which needs Gemini (Antigravity CLI).
  burnCaptions: { enabled: false, stylePreset: "clean", size: "medium", position: "low", font: "montserrat", animation: "none" },
};

export const DEFAULT_RVS: RvsParams = {
  enabled: true,
  assignedEngine: DEFAULT_ENGINE,
  strictness: "advisory",
  minDurationSec: 5,
  maxDurationSec: 90,
  checkHookFirst3Sec: true,
  maxRevisionLoops: 2,
};

/*
 * Caption caps are starting values to edit, not platform limits. They sit well
 * under each platform's own limit. YouTube shows the first 3 hashtags above a
 * video's title, hence 3.
 */
export const DEFAULT_SEO: SeoParams = {
  assignedEngine: DEFAULT_ENGINE,
  modelHint: null,
  language: "auto",
  customRules: [],
  platformCaps: {
    tiktok: { maxChars: 2200, maxHashtags: 5 },
    facebook: { maxChars: 2200, maxHashtags: 5 },
    instagram: { maxChars: 2200, maxHashtags: 5 },
    youtube: { maxChars: 5000, maxHashtags: 3 },
  },
  affiliate: { productName: "", affiliateUrlOrCode: "", disclosureTag: "#ad", ctaStyle: "soft" },
};

export const DEFAULT_SCHEDULER: SchedulerParams = {
  timezone: "Asia/Manila",
  dailySlots: [
    { time: "00:00", label: "midnight scroll" },
    { time: "12:00", label: "lunch" },
    { time: "18:00", label: "after office" },
  ],
  activeDays: [0, 1, 2, 3, 4, 5, 6],
  maxPostsPerDay: 3,
  platformStaggerMinutes: 10,
  collisionStrategy: "next-open",
};

export const DEFAULT_MANAGER: ManagerParams = {
  executionMode: "run-all",
  checks: {
    checkCaptions: true,
    checkTimes: true,
    checkDuplicateCopy: true,
    checkAffiliateDisclosure: true,
    checkFilesExist: true,
  },
  warnOnSlotVideoMismatch: true,
  maxRetriesPerBot: 2,
  maxCliCallsPerBatch: 40,
};

export const DEFAULT_POSTING: PostingParams = {
  platforms: {
    tiktok: { enabled: true, accountLabel: null },
    facebook: { enabled: false, accountLabel: null },
    instagram: { enabled: false, accountLabel: null },
    youtube: { enabled: false, accountLabel: null },
  },
  defaultVisibility: "scheduled",
  deliveryMode: "hand-to-claude",
  includeUploadChecklist: true,
};
