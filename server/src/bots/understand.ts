import { MAX_ON_SCREEN_CHARS, MAX_TRANSCRIPT_CHARS } from "@powsy/shared";

/*
 * Step one of the SEO Caption bot: learn what is in the video. No local model is used.
 * - Gemini (agy) is given the video file itself and both watches and hears it. This was
 *   tested on 2026-12-21: agy 1.6.1 reads a workspace file named with @ as native
 *   audio or video ("ContentLayers frames, audio") and returned exact transcripts.
 * - Claude (fallback) opens still frames with its Read tool. It can't hear, so the
 *   transcript stays empty and the creator's note matters more.
 */

/** Gemini answers this when the file did not reach it as sound and pictures. */
export const CANNOT_HEAR = "CANNOT_HEAR";

export const UNDERSTAND_JSON_SCHEMA = {
  type: "object",
  properties: {
    transcript: { type: "string", maxLength: MAX_TRANSCRIPT_CHARS },
    language: { type: "string", maxLength: 16 },
    onScreen: { type: "string", maxLength: MAX_ON_SCREEN_CHARS },
  },
  required: ["transcript", "language", "onScreen"],
  additionalProperties: false,
} as const;

/** `fileName` is a bare name inside agy's working folder, from the app's own id. */
export function geminiUnderstandPrompt(fileName: string, kind: "video" | "audio"): string {
  const what = kind === "video" ? "Watch and listen to the video file" : "Listen to the audio file";
  return [
    `${what} @${fileName}.`,
    "Do not run any commands, scripts or programs, and do not open any other file. Use only your own ability to see and hear the file.",
    "transcript: the spoken words exactly as said, without translating. Speakers may use Tagalog, English or Taglish (both mixed); keep their wording. Use an empty string when nobody speaks.",
    'language: the code of the spoken language: "en", "tl", "tl-en" for Taglish, or "none" when nobody speaks.',
    kind === "video"
      ? "onScreen: one or two plain sentences on what the video shows: people, products, setting, any on-screen text."
      : 'onScreen: "Audio only."',
    `If the file did not reach you as ${kind === "video" ? "pictures and sound" : "sound"}, set transcript to ${CANNOT_HEAR}.`,
  ].join("\n");
}

/** `frameNames` are bare names inside Claude's working folder. */
export function claudeFramesPrompt(frameNames: readonly string[]): string {
  return [
    `Use the Read tool to open each of these image files, in this order: ${frameNames.join(", ")}.`,
    "They are still frames, in time order, from one short social media video. Open no other files.",
    'You cannot hear the video, so set transcript to "" and language to "none".',
    "onScreen: one or two plain sentences on what the video shows: people, products, setting, any on-screen text (copy short text exactly).",
  ].join("\n");
}
