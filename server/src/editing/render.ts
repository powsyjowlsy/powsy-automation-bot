import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EditorParams, EditPlan, EditResult, EditTrim } from "@powsy/shared";
import { MediaError, probeFile, type ProbeInfo, type Runner } from "../media/probe.js";
import type { CaptionFonts, FontStore } from "../fonts/store.js";
import { buildAss, type AssInput } from "./ass.js";
import { cleanLines, mapLines, snapLines, type CaptionLine, type SpeechLine } from "./captions.js";
import { frameCount, parseSilences, planCuts, type Silence } from "./cuts.js";
import { audioGraph, detectArgs, HDR_NOTE, isHdr, lengthArgs, measureArgs, renderArgs, videoGraph, type CutGraphInput } from "./graph.js";
import { clampGain, correctGain, gainChain, isAlmostSilent, loudnessNote, measureFilter, parseLoudness, SILENT_NOTE, type LoudnessTry } from "./loudness.js";
import { watermarkProblem } from "./watermark.js";

/*
 * Makes one edited clip with FFmpeg. The source is only ever read. The clip is written
 * under a temporary name and gets its real name once it has been checked.
 */

export interface ToolDeps {
  readonly run: Runner;
  readonly ffmpeg: string;
  readonly signal: AbortSignal;
}

export interface RenderDeps extends ToolDeps {
  readonly ffprobe: string;
  readonly fonts: Pick<FontStore, "forCaptions">;
}

export interface FfmpegFeatures {
  readonly ass: boolean;
  readonly zscale: boolean;
  readonly tonemap: boolean;
}

export const NO_TEXT_NOTE = "Captions were left out: this FFmpeg can't draw text.";
export const NO_TIMING_NOTE = "Captions were left out: Gemini couldn't time the speech.";
export const NO_FONT_NOTE = "Captions were left out: the app's own caption font is missing or damaged. Install the app again to get it back.";
const NOBODY_SPEAKS_NOTE = "Captions were left out: nobody speaks in this clip.";
const DISK_FULL = "The disk is full, so the edited clip could not be saved.";
const MAX_ERROR_CHARS = 300;
const LENGTH_TOLERANCE_MS = 250;
/** A smaller difference between picture and sound is not worth a word. */
const UNEVEN_TRACKS_MS = 1000;
const MAX_NOTES = 10;

const MAX_ANALYSE_MS = 15 * 60_000;
const analyseTimeoutMs = (lengthMs: number): number => Math.min(MAX_ANALYSE_MS, 60_000 + 2 * lengthMs);
const renderTimeoutMs = (lengthMs: number): number => Math.min(60 * 60_000, 5 * 60_000 + 12 * lengthMs);

/** Runs FFmpeg and returns what it logged. `task` finishes the sentence "FFmpeg could not ...". */
export async function ffmpeg(deps: ToolDeps, task: string, args: readonly string[], timeoutMs: number, cwd?: string): Promise<{ stdout: string; stderr: string }> {
  const res = await deps.run(deps.ffmpeg, { args, timeoutMs, signal: deps.signal, ...(cwd === undefined ? {} : { cwd }) });
  if (res.aborted || deps.signal.aborted) throw new MediaError("The edit was stopped.");
  if (res.timedOut) throw new MediaError(`FFmpeg took too long to ${task}.`);
  if (res.exitCode !== 0) {
    if (res.stderr.includes("No space left on device")) throw new MediaError(DISK_FULL);
    // The reason is at the end of FFmpeg's log.
    throw new MediaError(`FFmpeg could not ${task}: ${res.stderr.trim().slice(-MAX_ERROR_CHARS)}`);
  }
  return res;
}

const featureCache = new WeakMap<Runner, Map<string, FfmpegFeatures>>();

/** Which optional filters this FFmpeg was built with. Asked once for each program. */
export async function ffmpegFeatures(run: Runner, exe: string, signal: AbortSignal): Promise<FfmpegFeatures> {
  const known = featureCache.get(run) ?? new Map<string, FfmpegFeatures>();
  featureCache.set(run, known);
  const cached = known.get(exe);
  if (cached !== undefined) return cached;
  const { stdout } = await ffmpeg({ run, ffmpeg: exe, signal }, "list its filters", ["-hide_banner", "-filters"], 30_000);
  // One filter per line: flags, name, then its inputs and outputs ("V->V").
  const names = new Set([...stdout.matchAll(/^\s*\S+\s+(\S+)\s+\S*->\S*/gm)].map((m) => m[1]));
  const features = { ass: names.has("ass"), zscale: names.has("zscale"), tonemap: names.has("tonemap") };
  known.set(exe, features);
  return features;
}

/** Where a track ends, for files that don't store it, such as live recordings. Null when FFmpeg can't tell either. */
async function readLength(deps: ToolDeps, input: string, track: "v" | "a"): Promise<number | null> {
  const { stdout } = await ffmpeg(deps, "read this video to its end", lengthArgs(input, track), MAX_ANALYSE_MS);
  const micros = Number([...stdout.matchAll(/^out_time_us=(\S+)/gm)].at(-1)?.[1]);
  return Number.isFinite(micros) && micros > 0 ? Math.round(micros / 1000) : null;
}

export async function detectSilences(deps: ToolDeps, of: { input: string; noiseDb: number; minDurationSec: number; lengthMs: number }): Promise<Silence[]> {
  const args = detectArgs(of.input, of.noiseDb, of.minDurationSec);
  const { stderr } = await ffmpeg(deps, "listen for quiet parts", args, analyseTimeoutMs(of.lengthMs));
  return parseSilences(stderr);
}

/** The gain that brings the cut sound to the target and what it measured, or null for almost silent sound. */
export async function measureLoudness(
  deps: ToolDeps,
  of: { input: string; cut: CutGraphInput; targetLufs: number; lengthMs: number },
): Promise<{ gainDb: number; lufs: number } | null> {
  const measure = async (gain: number | null): Promise<number> => {
    const filter = measureFilter(of.targetLufs);
    const graph = audioGraph(of.cut, gain === null ? filter : `${gainChain(gain)},${filter}`);
    const { stderr } = await ffmpeg(deps, "measure the loudness", measureArgs(of.input, graph), analyseTimeoutMs(of.lengthMs));
    const lufs = parseLoudness(stderr);
    if (lufs === null) throw new MediaError("FFmpeg's loudness report could not be read.");
    return lufs;
  };

  const raw = await measure(null);
  if (isAlmostSilent(raw)) return null;
  const tries: LoudnessTry[] = [];
  let gain = clampGain(of.targetLufs - raw);
  for (;;) {
    tries.push({ gain, lufs: await measure(gain) });
    const next = correctGain(of.targetLufs, tries);
    if (next.done) return { gainDb: next.gain, lufs: next.lufs };
    gain = next.gain;
  }
}

export interface RenderEditInput {
  /** Absolute path of the original. */
  readonly source: string;
  readonly settings: EditorParams;
  /** Ignored, as "off", when cutting is switched off in the settings. */
  readonly trim: EditTrim;
  /** Skipped from the start of the source. */
  readonly startAtMs: number;
  readonly reason: string | null;
  /**
   * Null: no captions are wanted. `lines` are timed on the source; null means they could
   * not be had (the caller says why in `notes`), and an empty list that nobody speaks.
   */
  readonly captions: { readonly lines: readonly SpeechLine[] | null } | null;
  /** A longer clip than this is not made. Null: any length will do. */
  readonly maxLengthMs: number | null;
  readonly notes: readonly string[];
  /**
   * Called once the plan is made. Says where the finished clip goes (a `.mp4` path) and
   * which folder may hold work files.
   */
  readonly claim: (plan: EditPlan) => { readonly output: string; readonly workDir: string };
}

export interface RenderedEdit {
  readonly plan: EditPlan;
  readonly result: EditResult;
  readonly outputPath: string;
}

function unevenTracksNote(pictureMs: number, soundMs: number | null): string | null {
  if (soundMs === null || Math.abs(pictureMs - soundMs) <= UNEVEN_TRACKS_MS) return null;
  const seconds = (Math.abs(pictureMs - soundMs) / 1000).toFixed(1);
  return soundMs < pictureMs
    ? `The sound ends ${seconds} s before the picture, so the rest of the clip is silent.`
    : `The picture ends ${seconds} s before the sound, so the clip ends there too.`;
}

function checkMaxLength(lengthMs: number, maxLengthMs: number | null): void {
  if (maxLengthMs === null || lengthMs <= maxLengthMs) return;
  throw new MediaError(`The new edit would be ${(lengthMs / 1000).toFixed(1)} s long; the longest allowed is ${Number((maxLengthMs / 1000).toFixed(1))} s.`);
}

function checkClip(made: ProbeInfo, plan: EditPlan, hasAudio: boolean, plannedMs: number): void {
  const wrong = (what: string): MediaError => new MediaError(`The edited clip came out with ${what}, so it was not kept.`);
  if (made.width !== plan.width || made.height !== plan.height) throw wrong("the wrong size");
  if (made.hasAudio !== hasAudio) throw wrong(hasAudio ? "no sound" : "sound it should not have");
  if (made.durationMs === null || Math.abs(made.durationMs - plannedMs) > LENGTH_TOLERANCE_MS) throw wrong("the wrong length");
}

const exists = (file: string): Promise<boolean> =>
  stat(file).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    },
  );

/** What the `ass` filter reads: captions.ass, and a folder with only the fonts it needs. */
export async function writeCaptionFiles(folder: string, input: AssInput): Promise<void> {
  const fontsDir = path.join(folder, "fonts");
  await mkdir(fontsDir, { recursive: true });
  for (const { entry, data } of new Set([input.fonts.main, input.fonts.spare])) await writeFile(path.join(fontsDir, entry.file), data);
  await writeFile(path.join(folder, "captions.ass"), buildAss(input), "utf8");
}

export async function renderEdit(deps: RenderDeps, input: RenderEditInput): Promise<RenderedEdit> {
  const { source, settings } = input;
  const { resolution, fps, watermarkPath } = settings;
  if (watermarkPath !== null) {
    const problem = await watermarkProblem(watermarkPath);
    if (problem !== null) throw new MediaError(problem);
  }

  const info = await probeFile(deps.run, deps.ffprobe, source, deps.signal);
  const { hasAudio } = info;
  const pictureMs = info.hasVideo ? (info.videoDurationMs ?? (await readLength(deps, source, "v"))) : null;
  if (pictureMs === null) throw new MediaError("FFmpeg could not tell how long this video's picture is.");
  const soundMs = hasAudio ? (info.audioDurationMs ?? (await readLength(deps, source, "a"))) : null;
  const fileMs = info.durationMs ?? Math.max(pictureMs, soundMs ?? 0);

  const trim: EditTrim = settings.trimSilence.enabled ? input.trim : "off";
  const captions = hasAudio ? input.captions : null;
  const features = await ffmpegFeatures(deps.run, deps.ffmpeg, deps.signal);
  const { noiseDb, minDurationSec } = settings.trimSilence;
  // The same silences decide the cuts and correct the caption times.
  const needsSilences = hasAudio && (trim !== "off" || (captions?.lines?.length ?? 0) > 0);
  const silences = needsSilences ? await detectSilences(deps, { input: source, noiseDb, minDurationSec, lengthMs: fileMs }) : [];

  const cuts = planCuts({ durationMs: pictureMs, soundMs, fps, silences, trim, minDurationSec, startAtMs: input.startAtMs });
  if (cuts.keeps.length === 0) throw new MediaError("This video is too short to edit.");
  const cut: CutGraphInput = { fps, keeps: cuts.keeps, sourceFrames: frameCount(Math.max(pictureMs, soundMs ?? 0), fps) };
  const plannedMs = (cuts.keeps.reduce((sum, k) => sum + k.to - k.from, 0) * 1000) / fps;
  checkMaxLength(plannedMs, input.maxLengthMs);

  const notes: string[] = [];
  const toneMap = isHdr(info.colorTransfer) && features.zscale && features.tonemap;
  if (isHdr(info.colorTransfer) && !toneMap) notes.push(HDR_NOTE);
  const uneven = unevenTracksNote(pictureMs, soundMs);
  if (uneven !== null) notes.push(uneven);
  if (cuts.note !== null) notes.push(cuts.note);

  let drawn: CaptionLine[] = [];
  let fonts: CaptionFonts | null = null;
  let captionsWanted = captions !== null;
  let captionNote: string | null = null;
  if (captions !== null && captions.lines !== null) {
    // Nothing is said after the sound has ended.
    const seconds = Math.min(pictureMs, soundMs ?? pictureMs) / 1000;
    drawn = mapLines(snapLines(cleanLines(captions.lines, seconds), silences, seconds), cuts.keeps, fps);
    if (captions.lines.length === 0) {
      captionsWanted = false;
      captionNote = NOBODY_SPEAKS_NOTE;
    } else if (drawn.length === 0) {
      captionNote = NO_TIMING_NOTE;
    } else if (!features.ass) {
      drawn = [];
      captionNote = NO_TEXT_NOTE;
    } else {
      fonts = await deps.fonts.forCaptions(settings.burnCaptions.font);
      captionNote = fonts === null ? NO_FONT_NOTE : fonts.note;
      if (fonts === null) drawn = [];
    }
  }
  const captionStyle = fonts === null ? null : settings.burnCaptions.stylePreset;

  const plan: EditPlan = {
    version: 1,
    mode: "edit",
    width: resolution.width,
    height: resolution.height,
    fps,
    trim,
    startAtMs: input.startAtMs,
    captions: captionStyle,
    keeps: cuts.keeps,
    sourceDurationMs: fileMs,
    cutCount: cuts.cutCount,
    cutMs: cuts.cutMs,
    reason: input.reason,
  };
  const { output, workDir } = input.claim(plan);
  const partial = output.replace(/\.mp4$/, ".part.mp4");
  if (partial === output) throw new MediaError("The edited clip must be an .mp4 file.");
  if (await exists(output)) throw new MediaError(`A clip is already saved as ${path.basename(output)}, so it was not written over.`);

  let tail: string | null = null;
  if (hasAudio && settings.normalizeLoudness.enabled) {
    const { targetLufs } = settings.normalizeLoudness;
    const loudness = await measureLoudness(deps, { input: source, cut, targetLufs, lengthMs: fileMs });
    if (loudness === null) notes.push(SILENT_NOTE);
    else {
      tail = gainChain(loudness.gainDb);
      const note = loudnessNote(targetLufs, loudness.lufs);
      if (note !== null) notes.push(note);
    }
  }
  if (captionNote !== null) notes.push(captionNote);
  notes.push(...input.notes);

  const picture = videoGraph({
    ...cut,
    width: plan.width,
    height: plan.height,
    sourceWidth: info.width,
    sourceHeight: info.height,
    pixelShape: info.pixelShape,
    toneMap,
    watermark: watermarkPath !== null,
    captions: captionStyle !== null,
  });
  const graph = hasAudio ? `${picture};${audioGraph(cut, tail)}` : picture;

  try {
    await mkdir(path.dirname(output), { recursive: true });
    if (fonts !== null) await writeCaptionFiles(workDir, { width: plan.width, height: plan.height, look: settings.burnCaptions, fonts, lines: drawn });
    const args = renderArgs({ input: source, watermarkPath, graph, hasAudio, fps, output: partial });
    // FFmpeg finds captions.ass and the fonts in the folder it runs in.
    await ffmpeg(deps, "make the edited clip", args, renderTimeoutMs(fileMs), captionStyle === null ? undefined : workDir);
    const made = await probeFile(deps.run, deps.ffprobe, partial, deps.signal);
    checkClip(made, plan, hasAudio, plannedMs);
    checkMaxLength(made.durationMs ?? plannedMs, input.maxLengthMs);
    const { size } = await stat(partial);
    await rename(partial, output);
    return {
      plan,
      outputPath: output,
      result: {
        durationMs: made.durationMs,
        width: made.width,
        height: made.height,
        sizeBytes: size,
        hasAudio,
        captionsWanted,
        captionsBurned: captionStyle !== null,
        notes: notes.slice(0, MAX_NOTES),
      },
    };
  } catch (error) {
    await rm(partial, { force: true, maxRetries: 3 });
    if (error instanceof Error && "code" in error && error.code === "ENOSPC") throw new MediaError(DISK_FULL);
    throw error;
  } finally {
    if (fonts !== null) await rm(path.join(workDir, "fonts"), { recursive: true, force: true, maxRetries: 3 });
  }
}
