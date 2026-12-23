import { rm } from "node:fs/promises";
import path from "node:path";
import type { Batch, BotParamsMap, EditPlan, EditTrim } from "@powsy/shared";
import { renderEdit } from "../editing/render.js";
import { watermarkProblem } from "../editing/watermark.js";
import { QuotaError } from "../engines/engineCalls.js";
import { createEdit, failEdit, finalEdit, nextAttempt, renderingEdits, setEditResult, type StoredEdit } from "../media/edits.js";
import { mediaDirs } from "../media/paths.js";
import { MediaError } from "../media/probe.js";
import type { StoredVideo } from "../media/videos.js";
import { speechFor } from "./speechLines.js";
import { toolPath, type PipelineDeps, type StageLog } from "./stage.js";
import type { Understanding } from "./understanding.js";

/* The Video Editor's work on one video: plan, captions, render, and the row that records it. */

export interface EditorTools {
  readonly deps: PipelineDeps;
  readonly log: StageLog;
  readonly understanding: Understanding;
}

export interface EditRequest {
  readonly video: StoredVideo;
  readonly batch: Batch;
  readonly params: BotParamsMap;
  readonly trim: EditTrim;
  /** Skipped from the start of the source. */
  readonly startAtMs: number;
  readonly captions: boolean;
  /** Why this is a re-edit; null for a first edit. */
  readonly reason: string | null;
}

const INTERRUPTED = "The app was closed while this clip was being made.";

const count = (n: number, thing: string): string => `${n} ${thing}${n === 1 ? "" : "s"}`;

function clock(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** A plan's cuts, without the start that a re-edit skips on request. */
export function quietCuts({ startAtMs, fps, keeps, cutCount, cutMs }: EditPlan): { count: number; ms: number } {
  const startFrame = Math.floor((startAtMs / 1000) * fps);
  if (startFrame === 0 || keeps[0]?.from !== startFrame) return { count: cutCount, ms: cutMs };
  return { count: cutCount - 1, ms: cutMs - Math.round((startFrame / fps) * 1000) };
}

function clipPath(dataDir: string, params: BotParamsMap, videoId: string, attempt: number, ending: ".mp4" | ".part.mp4"): string {
  return path.join(mediaDirs(dataDir, params.loader.stagingDir).edited, `${videoId}-${attempt}${ending}`);
}

/** A plan for an edit that cuts nothing or never got as far as a plan. */
function emptyPlan(mode: EditPlan["mode"], { video, params, trim, startAtMs, reason }: Omit<EditRequest, "batch" | "captions">): EditPlan {
  const { resolution, fps } = params.editor;
  return {
    version: 1,
    mode,
    width: resolution.width,
    height: resolution.height,
    fps,
    trim,
    startAtMs,
    captions: null,
    keeps: [],
    sourceDurationMs: video.durationMs,
    cutCount: 0,
    cutMs: 0,
    reason,
  };
}

/** Clears what a closed app left behind: its half-made file, and a row that still says "rendering". */
export async function cleanUpInterrupted({ deps }: EditorTools, video: StoredVideo, batch: Batch, params: BotParamsMap): Promise<void> {
  for (const left of renderingEdits(deps.db, video.id, batch.id)) {
    await rm(clipPath(deps.dataDir, params, video.id, left.attempt, ".part.mp4"), { force: true, maxRetries: 3 });
    failEdit(deps.db, left.id, INTERRUPTED, deps.now());
  }
}

/**
 * Makes one edited clip and its row, which then waits for review. When it fails, the row
 * says why and the error is thrown on. Waiting for quota leaves no row: the job runs again.
 */
export async function makeEdit({ deps, log, understanding }: EditorTools, request: EditRequest, signal: AbortSignal): Promise<void> {
  const { video, batch, params, trim, startAtMs, reason } = request;
  const { db } = deps;
  const { watermarkPath } = params.editor;
  const workFolder = (attempt: number): string => path.join(mediaDirs(deps.dataDir, params.loader.stagingDir).work, video.id, `edit-${attempt}`);
  const row: { edit: StoredEdit | null } = { edit: null };
  log("editor", "info", "started", `Editing ${video.originalName}.`, video.id);

  try {
    // Checked before Gemini is asked, so a missing image costs no AI call.
    const problem = watermarkPath === null ? null : await watermarkProblem(watermarkPath);
    if (problem !== null) throw new MediaError(problem);
    const speech = request.captions ? await speechFor(deps, understanding, { video, batch, params, workDir: workFolder(nextAttempt(db, video.id)) }, signal) : null;

    const { plan, result, outputPath } = await renderEdit(
      { run: deps.run, ffmpeg: await toolPath(deps, "ffmpeg"), ffprobe: await toolPath(deps, "ffprobe"), signal },
      {
        source: video.storedPath,
        settings: params.editor,
        trim,
        startAtMs,
        reason,
        captions: speech,
        notes: speech?.notes ?? [],
        claim: (made) => {
          const edit = createEdit(db, { videoId: video.id, batchId: batch.id, plan: made, state: "rendering" }, deps.now());
          row.edit = edit;
          const quiet = quietCuts(made);
          if (quiet.count > 0) log("editor", "info", "progress", `Found ${count(quiet.count, "quiet part")} to cut (${(quiet.ms / 1000).toFixed(1)} s).`, video.id);
          return { output: clipPath(deps.dataDir, params, video.id, edit.attempt, ".mp4"), workDir: workFolder(edit.attempt) };
        },
      },
    );
    if (row.edit === null) throw new Error("The clip was made without a row for it.");
    setEditResult(db, row.edit.id, { outputPath, result }, deps.now());

    for (const note of result.notes) log("editor", "warn", "warning", note, video.id);
    const after = clock(result.durationMs ?? 0);
    const before = clock(plan.sourceDurationMs ?? result.durationMs ?? 0);
    log("editor", "info", "done", plan.cutCount === 0 ? `Edited: ${after}, no cuts.` : `Edited: ${before} to ${after}, ${count(plan.cutCount, "cut")}.`, video.id);
  } catch (err) {
    // When the app is closing, the row stays as it is and the next start cleans it up.
    if (!signal.aborted && !(err instanceof QuotaError)) {
      const failed = row.edit ?? createEdit(db, { videoId: video.id, batchId: batch.id, plan: emptyPlan("edit", request), state: "rendering" }, deps.now());
      failEdit(db, failed.id, err instanceof Error ? err.message : String(err), deps.now());
    }
    throw err;
  }
}

/** The editor stage for one video. */
export async function runEditor(tools: EditorTools, video: StoredVideo, batch: Batch, params: BotParamsMap, signal: AbortSignal): Promise<void> {
  const { deps, log } = tools;
  await cleanUpInterrupted(tools, video, batch, params);
  // The job can run again when the app closed right after the edit was made.
  if (finalEdit(deps.db, video.id, batch.id) !== null) return;

  const first = { video, batch, params, trim: params.editor.trimSilence.enabled ? "normal" : "off", startAtMs: 0, reason: null } as const;
  if (params.editor.enabled) {
    await makeEdit(tools, { ...first, captions: params.editor.burnCaptions.enabled }, signal);
    return;
  }
  createEdit(deps.db, { videoId: video.id, batchId: batch.id, state: "reviewing", plan: emptyPlan("original", { ...first, trim: "off" }) }, deps.now());
  log("editor", "info", "done", "Editing is off, so the clip goes on unchanged.", video.id);
}
