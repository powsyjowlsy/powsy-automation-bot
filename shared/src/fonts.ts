import { z } from "zod";
import { EditorParamsSchema, FontIdSchema } from "./bots.js";

/** A font captions can be drawn in, as the settings screen lists it. */
export const CaptionFontSchema = z.object({
  id: FontIdSchema,
  name: z.string().min(1),
  sizeBytes: z.number().int().positive(),
  /** Comes with the app, so it can't be removed. */
  builtIn: z.boolean(),
  /** On this computer and undamaged, so it can be used now. */
  installed: z.boolean(),
});
export type CaptionFont = z.infer<typeof CaptionFontSchema>;

export const FontListSchema = z.object({ fonts: z.array(CaptionFontSchema) });
export type FontList = z.infer<typeof FontListSchema>;

/** Asks for a short made-up clip with these captions. The answer is an MP4 file. */
export const CaptionPreviewRequestSchema = z.strictObject({
  look: EditorParamsSchema.shape.burnCaptions.omit({ enabled: true }),
  /** The size of the finished clips. The preview has the same shape. */
  resolution: EditorParamsSchema.shape.resolution,
});
export type CaptionPreviewRequest = z.infer<typeof CaptionPreviewRequestSchema>;
