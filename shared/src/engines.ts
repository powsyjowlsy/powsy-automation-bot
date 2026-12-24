import { z } from "zod";

/**
 * AI engines the app can run a bot on. Both are signed-in local CLIs that use a
 * subscription, never an API key.
 * - claude-cli: Claude Code (`claude -p`) on the user's Claude plan. The default.
 * - antigravity-cli: Antigravity CLI (`agy -p`) on the user's Google AI plan. Experimental.
 *   Gemini CLI is not an option: it stopped serving personal Google AI plans on 2026-06-18.
 */
export const ENGINE_IDS = ["claude-cli", "antigravity-cli"] as const;
export const EngineIdSchema = z.enum(ENGINE_IDS);
export type EngineId = z.infer<typeof EngineIdSchema>;

export const DEFAULT_ENGINE: EngineId = "claude-cli";

export const ENGINE_LABELS: Readonly<Record<EngineId, string>> = {
  "claude-cli": "Claude (Claude Code)",
  "antigravity-cli": "Gemini (Antigravity CLI, experimental)",
};

/**
 * Environment variables that would switch a CLI from the subscription login to
 * pay-per-use API billing. The app refuses to run while any is set and strips
 * them from every child process.
 */
export const BLOCKED_API_KEY_VARS = ["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"] as const;

export const CheckStatusSchema = z.enum(["ok", "warn", "fail"]);
export type CheckStatus = z.infer<typeof CheckStatusSchema>;

export const ENGINE_CHECK_IDS = [
  "api-keys-env",
  "claude-installed",
  "claude-login",
  "claude-extra-usage",
  "antigravity",
  "ffmpeg",
  "ffprobe",
  "agy-credits",
] as const;
export const EngineCheckIdSchema = z.enum(ENGINE_CHECK_IDS);
export type EngineCheckId = z.infer<typeof EngineCheckIdSchema>;

export const EngineCheckSchema = z.object({
  id: EngineCheckIdSchema,
  label: z.string(),
  status: CheckStatusSchema,
  /** A failed required check blocks all bot work. Optional ones only turn a feature off. */
  required: z.boolean(),
  detail: z.string(),
  fix: z.string().nullable(),
  /** True when the program was not found, so installing it is what helps. */
  missing: z.boolean().optional(),
});
export type EngineCheck = z.infer<typeof EngineCheckSchema>;

export const EngineReportSchema = z.object({
  checkedAt: z.iso.datetime(),
  /** True when no required check failed. Bots must not start otherwise. */
  ready: z.boolean(),
  /** Which AI engines can take work right now. */
  engines: z.object({
    "claude-cli": z.boolean(),
    "antigravity-cli": z.boolean(),
  }),
  /**
   * Gemini can watch and hear videos: Antigravity CLI passed its test prompt and its
   * paid AI credits are off. Without it the SEO bot falls back to Claude looking at
   * still frames, which can't hear speech.
   */
  transcription: z.boolean(),
  checks: z.array(EngineCheckSchema),
});
export type EngineReport = z.infer<typeof EngineReportSchema>;
