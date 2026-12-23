import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Batch, BotParamsMap, EditResult } from "@powsy/shared";
import { z } from "zod";
import type { Db } from "../db/database.js";
import type { SpeechLine } from "../editing/captions.js";
import { ffmpegFeatures, NO_TEXT_NOTE } from "../editing/render.js";
import { EngineFailedError, EngineSetupError, callEngine } from "../engines/engineCalls.js";
import { extractAudio } from "../media/ffmpeg.js";
import { probeFile } from "../media/probe.js";
import type { StoredVideo } from "../media/videos.js";
import { toolPath, type PipelineDeps, type StageLog } from "./stage.js";
import { geminiMediaTimeoutMs, type Understanding } from "./understanding.js";

/*
 * When each line of a video is spoken, for burned captions. Gemini listens once per
 * video and its answer is stored as it came, so re-edits and later batches ask nothing.
 */

const MAX_LINES = 400;

const LEFT_OUT = "Captions were left out:";
const NOT_READY_NOTE = "Captions were left out: Gemini isn't ready.";
const NO_TIMING_NOTE = "Captions were left out: Gemini couldn't time the speech.";

const SpeechLinesSchema = z.array(z.strictObject({ startSec: z.number(), endSec: z.number(), text: z.string() })).max(MAX_LINES);

export const SpeechAnswerSchema = z.strictObject({ heard: z.boolean(), lines: SpeechLinesSchema });

const SPEECH_JSON_SCHEMA = {
  type: "object",
  properties: {
    heard: { type: "boolean" },
    lines: {
      type: "array",
      maxItems: MAX_LINES,
      items: {
        type: "object",
        properties: { startSec: { type: "number" }, endSec: { type: "number" }, text: { type: "string" } },
        required: ["startSec", "endSec", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["heard", "lines"],
  additionalProperties: false,
} as const;

/** `fileName` is a bare name inside agy's working folder, made by the app. */
function speechPrompt(fileName: string): string {
  return [
    `Listen to the audio file @${fileName}.`,
    "Do not run any commands, scripts or programs, and do not open any other file. Use only your own ability to hear the file.",
    "Write down the spoken words exactly as said, without translating, split into short caption lines of at most 7 words, in order. Speakers may use Tagalog, English or Taglish (both mixed); keep their wording.",
    "startSec and endSec are seconds from the start of the file, with two decimals: when the line's first word starts and its last word ends.",
    "If nobody speaks, use an empty list. Set heard to false only if the file did not reach you as sound.",
  ].join("\n");
}

const RowSchema = z.object({ lines_json: z.string() });

/** The lines Gemini heard in this video, or null when it has not listened yet. */
export function storedSpeechLines(db: Db, videoId: string): SpeechLine[] | null {
  const raw = db.prepare("SELECT lines_json FROM video_speech_lines WHERE video_id = ?").get(videoId);
  return raw === undefined ? null : SpeechLinesSchema.parse(JSON.parse(RowSchema.parse(raw).lines_json));
}

function saveSpeechLines(db: Db, videoId: string, lines: readonly SpeechLine[], now: Date): void {
  db.prepare(
    `INSERT INTO video_speech_lines (video_id, lines_json, created_at) VALUES (?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET lines_json = excluded.lines_json, created_at = excluded.created_at`,
  ).run(videoId, JSON.stringify(lines), now.toISOString());
}

export interface SpeechRequest {
  readonly video: StoredVideo;
  readonly batch: Batch;
  readonly params: BotParamsMap;
  /** May hold the sound when the Loader made no WAV. */
  readonly workDir: string;
  readonly log: StageLog;
}

/** `lines` null: they could not be had, for the reason in `notes`. */
export interface Speech {
  readonly lines: SpeechLine[] | null;
  readonly notes: readonly string[];
}

/** What an edit's notes say about captions that were wanted and not drawn. */
export function captionNotes({ captionsWanted, captionsBurned, notes }: EditResult): string[] {
  return captionsWanted && !captionsBurned ? notes.filter((n) => n.startsWith(LEFT_OUT)) : [];
}

/** Null when the video has no sound. Quota, budget and stop requests end the job, as for every AI call. */
export async function speechFor(deps: PipelineDeps, understanding: Understanding, { video, batch, params, workDir, log }: SpeechRequest, signal: AbortSignal): Promise<Speech | null> {
  const stored = storedSpeechLines(deps.db, video.id);
  if (stored !== null) return { lines: stored, notes: [] };

  let wav = video.audioPath !== null && (await deps.fileExists(video.audioPath)) ? video.audioPath : null;
  if (wav === null && !(await probeFile(deps.run, await toolPath(deps, "ffprobe"), video.storedPath, signal)).hasAudio) return null;

  const without = (note: string): Speech => ({ lines: null, notes: [note] });
  const ffmpeg = await toolPath(deps, "ffmpeg");
  // No AI call for captions that could not be drawn.
  if (!(await ffmpegFeatures(deps.run, ffmpeg, signal)).ass) return without(NO_TEXT_NOTE);
  const report = await understanding.engineReport();
  if (!understanding.usable(report).transcription) return without(NOT_READY_NOTE);

  if (wav === null) {
    await mkdir(workDir, { recursive: true });
    wav = path.join(workDir, "speech.wav");
    await extractAudio(deps.run, ffmpeg, video.storedPath, wav, video.durationMs, signal);
  }
  // The call can take minutes, so the log says what the editor is waiting for.
  log("editor", "info", "progress", "Gemini is listening for the caption timing.", video.id);
  try {
    const answer = await callEngine(deps, understanding.callContext("editor", batch, video, params), {
      engine: "antigravity-cli",
      prompt: speechPrompt(path.basename(wav)),
      schema: SpeechAnswerSchema,
      jsonSchema: SPEECH_JSON_SCHEMA,
      timeoutMs: geminiMediaTimeoutMs(video.durationMs),
      modelHint: null,
      cwd: path.dirname(wav),
      signal,
    });
    if (!answer.heard) return without(NO_TIMING_NOTE);
    saveSpeechLines(deps.db, video.id, answer.lines, deps.now());
    return { lines: answer.lines, notes: [] };
  } catch (err) {
    if (signal.aborted) throw err;
    if (err instanceof EngineSetupError) {
      understanding.markGeminiDown("editor", report, err, video.id);
      return without(NOT_READY_NOTE);
    }
    if (err instanceof EngineFailedError) return without(NO_TIMING_NOTE);
    throw err;
  }
}
