import { z } from "zod";
import { LogSourceSchema } from "./registry.js";

export const VideoStatusSchema = z.enum(["queued", "processing", "ready", "needs_review", "failed", "posted"]);
export type VideoStatus = z.infer<typeof VideoStatusSchema>;

export const VideoAssetSchema = z.object({
  id: z.string().min(1),
  originalName: z.string().min(1).max(512),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  storedPath: z.string().min(1),
  audioPath: z.string().min(1).nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sizeBytes: z.number().int().nonnegative(),
  batchTag: z.string().nullable(),
  status: VideoStatusSchema,
  createdAt: z.iso.datetime(),
});
export type VideoAsset = z.infer<typeof VideoAssetSchema>;

/**
 * Where a transcript came from. No local speech model is used:
 * - antigravity-cli: Gemini watched and heard the video through `agy -p`.
 * - claude-frames: Claude looked at still frames. It can't hear, so `text` is empty.
 */
export const TranscriptSourceSchema = z.enum(["antigravity-cli", "claude-frames"]);
export type TranscriptSource = z.infer<typeof TranscriptSourceSchema>;

export const MAX_TRANSCRIPT_CHARS = 20_000;
export const MAX_ON_SCREEN_CHARS = 2_000;

/** What an AI engine reports after watching (and, for Gemini, hearing) a video. */
export const MediaUnderstandingSchema = z.object({
  /** The spoken words, as said. Empty when nothing is spoken or the engine can't hear. */
  transcript: z.string().max(MAX_TRANSCRIPT_CHARS),
  /** Language code of the speech, e.g. "en", "tl", or "tl-en" for Taglish; "none" when silent. */
  language: z.string().trim().min(1).max(16),
  /** One or two sentences on what the video shows. */
  onScreen: z.string().trim().min(1).max(MAX_ON_SCREEN_CHARS),
});
export type MediaUnderstanding = z.infer<typeof MediaUnderstandingSchema>;

export const TranscriptSchema = z.object({
  videoId: z.string().min(1),
  source: TranscriptSourceSchema,
  language: z.string().min(1).max(16),
  text: z.string().max(MAX_TRANSCRIPT_CHARS),
  onScreen: z.string().max(MAX_ON_SCREEN_CHARS).nullable(),
  createdAt: z.iso.datetime(),
});
export type Transcript = z.infer<typeof TranscriptSchema>;

/** The creator's own note on a video: context, product names, or pasted subtitles. */
export const VideoNoteSchema = z.strictObject({
  note: z.string().trim().max(4000).nullable(),
});

export const LogLevelSchema = z.enum(["info", "warn", "error"]);
export type LogLevel = z.infer<typeof LogLevelSchema>;

/**
 * "note" is a plain line, such as "settings saved", that changes no bot's state. It exists
 * only in the stream: the database stores a note as a line with no kind.
 */
export const EventKindSchema = z.enum(["queued", "started", "progress", "done", "warning", "failed", "note"]);
export type EventKind = z.infer<typeof EventKindSchema>;

/** One line of the live Bot log, sent over SSE. */
export const PipelineEventSchema = z.object({
  id: z.number().int().positive(),
  at: z.iso.datetime(),
  bot: LogSourceSchema,
  kind: EventKindSchema,
  level: LogLevelSchema,
  message: z.string().min(1).max(2000),
  videoId: z.string().nullable(),
});
export type PipelineEvent = z.infer<typeof PipelineEventSchema>;

/** What a bot is doing right now, for the canvas badges and the office animations. */
export const BotStateSchema = z.enum(["idle", "working", "done", "warning", "error"]);
export type BotState = z.infer<typeof BotStateSchema>;
