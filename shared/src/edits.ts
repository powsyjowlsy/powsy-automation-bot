import { z } from "zod";
import { CaptionStyleSchema } from "./bots.js";
import { EngineIdSchema } from "./engines.js";

/*
 * One edit is one run of the Video Editor on a video: what was planned, what FFmpeg
 * made, and what the review said. Re-edits and later batches add new edits.
 */

/** "planning" is allowed by the database but not used. */
export const EditStateSchema = z.enum(["planning", "rendering", "reviewing", "passed", "failed"]);
export type EditState = z.infer<typeof EditStateSchema>;

export const EditTrimSchema = z.enum(["normal", "softer", "off"]);
export type EditTrim = z.infer<typeof EditTrimSchema>;

/** Frames on the output's frame grid, counted in the source: from is included, to is not. */
export const KeepRangeSchema = z.strictObject({ from: z.number().int().nonnegative(), to: z.number().int().positive() });
export type KeepRange = z.infer<typeof KeepRangeSchema>;

export const EditPlanSchema = z.strictObject({
  version: z.literal(1),
  /** "original" means no clip was made: the source file is used as it is. */
  mode: z.enum(["edit", "original"]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.union([z.literal(30), z.literal(60)]),
  trim: EditTrimSchema,
  /** Skipped from the start of the source. */
  startAtMs: z.number().int().nonnegative(),
  /** Null: no captions are drawn. */
  captions: CaptionStyleSchema.nullable(),
  /** Empty when mode is "original". */
  keeps: z.array(KeepRangeSchema),
  sourceDurationMs: z.number().int().nonnegative().nullable(),
  cutCount: z.number().int().nonnegative(),
  cutMs: z.number().int().nonnegative(),
  /** Why this is a re-edit. */
  reason: z.string().max(300).nullable(),
});
export type EditPlan = z.infer<typeof EditPlanSchema>;

export const EditResultSchema = z.strictObject({
  durationMs: z.number().int().nonnegative().nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sizeBytes: z.number().int().nonnegative(),
  hasAudio: z.boolean(),
  captionsWanted: z.boolean(),
  captionsBurned: z.boolean(),
  notes: z.array(z.string().min(1).max(300)).max(10),
});
export type EditResult = z.infer<typeof EditResultSchema>;

/** "revise": sent back for another edit. */
export const ReviewOutcomeSchema = z.enum(["passed", "failed", "unreviewed", "off", "revise"]);
export type ReviewOutcome = z.infer<typeof ReviewOutcomeSchema>;

export const ReviewProblemCodeSchema = z.enum(["too-short", "too-long", "weak-hook", "choppy-cuts", "lost-words", "hard-to-read", "picture", "sound", "other"]);
export type ReviewProblemCode = z.infer<typeof ReviewProblemCodeSchema>;

export const ReviewProblemSchema = z.strictObject({ code: ReviewProblemCodeSchema, message: z.string().min(1).max(200) });
export type ReviewProblem = z.infer<typeof ReviewProblemSchema>;

/** Values for the next plan, not differences. */
export const ReviewChangeSchema = z.strictObject({ trim: EditTrimSchema, startAtMs: z.number().int().nonnegative(), captions: z.boolean() });
export type ReviewChange = z.infer<typeof ReviewChangeSchema>;

export const EditReviewSchema = z.strictObject({
  outcome: ReviewOutcomeSchema,
  engine: EngineIdSchema.nullable(),
  problems: z.array(ReviewProblemSchema).max(8),
  change: ReviewChangeSchema.nullable(),
  at: z.iso.datetime(),
});
export type EditReview = z.infer<typeof EditReviewSchema>;

export const VideoEditSummarySchema = z.object({
  attempt: z.number().int().positive(),
  mode: EditPlanSchema.shape.mode,
  state: EditStateSchema,
  outcome: ReviewOutcomeSchema.nullable(),
});
export type VideoEditSummary = z.infer<typeof VideoEditSummarySchema>;

/** What the API sends about one edit. It never holds a file path. */
export const VideoEditSchema = VideoEditSummarySchema.extend({
  id: z.string().min(1),
  batchId: z.string().nullable(),
  error: z.string().nullable(),
  // From the plan and the result; null until known.
  sourceDurationMs: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  cutCount: z.number().int().nonnegative(),
  cutMs: z.number().int().nonnegative(),
  captionsBurned: z.boolean(),
  notes: z.array(z.string()),
  review: EditReviewSchema.nullable(),
  hasClip: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type VideoEdit = z.infer<typeof VideoEditSchema>;
