import { z } from "zod";
import { WhisperModelSchema } from "./bots.js";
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

export const TranscriptSegmentSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  text: z.string(),
});

export const TranscriptSchema = z.object({
  videoId: z.string().min(1),
  model: WhisperModelSchema,
  /** Detected or chosen language code, e.g. "tl" or "en". */
  language: z.string().min(1).max(16),
  text: z.string(),
  segments: z.array(TranscriptSegmentSchema),
  createdAt: z.iso.datetime(),
});
export type Transcript = z.infer<typeof TranscriptSchema>;

export const LogLevelSchema = z.enum(["info", "warn", "error"]);
export type LogLevel = z.infer<typeof LogLevelSchema>;

export const EventKindSchema = z.enum(["queued", "started", "progress", "done", "warning", "failed"]);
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
