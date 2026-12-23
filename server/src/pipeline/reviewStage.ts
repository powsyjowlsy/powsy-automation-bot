import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Batch, BotParamsMap, EditReview, EngineId } from "@powsy/shared";
import { REVIEW_JSON_SCHEMA, ReviewAnswerSchema, buildReviewPrompt, checkLength, editLength, judge, problemText, reEditReason, reviewFrameTimes, type ReviewAnswer, type ReviewMaterial } from "../bots/rvs.js";
import { inTransaction, type Db } from "../db/database.js";
import { BudgetExhaustedError, EngineFailedError, EngineSetupError, QuotaError, SignInLostError, callEngine, chooseEngine } from "../engines/engineCalls.js";
import { countReEdits, finalEdit, setEditResult, setEditReview, type StoredEdit } from "../media/edits.js";
import { extractFramesAt } from "../media/ffmpeg.js";
import { mediaDirs } from "../media/paths.js";
import { MediaError } from "../media/probe.js";
import { getTranscript, type StoredVideo } from "../media/videos.js";
import { cleanUpInterrupted, makeEdit, type EditorTools } from "./editorStage.js";
import { captionNotes, storedSpeechLines } from "./speechLines.js";
import { toolPath } from "./stage.js";
import { geminiMediaTimeoutMs } from "./understanding.js";

/*
 * RVS Revise's work on one video: review the edit, have it made again when a change would
 * help, and review the new one. Every step is stored before the next one starts, so a
 * restart or a wait for quota or a sign-in goes on from there.
 */

const CLAUDE_TIMEOUT_MS = 180_000;
const RE_EDIT_FAILED_NOTE = "The re-edit failed, so this edit is used.";
const MAX_NOTES = 10;

interface ReviewJob {
  readonly video: StoredVideo;
  readonly batch: Batch;
  readonly params: BotParamsMap;
}

type Reviewed = { readonly engine: EngineId; readonly answer: ReviewAnswer } | { readonly engine: null; readonly reason: string };

/** Asks one engine to look at the clip. Quota, budget, a lost sign-in and stop requests end the job. */
async function askForReview({ deps, log, understanding }: EditorTools, { video, batch, params }: ReviewJob, edit: StoredEdit, signal: AbortSignal): Promise<Reviewed> {
  const clip = edit.outputPath ?? video.storedPath;
  const lengthMs = editLength(edit);
  // An original that goes on unchanged keeps its own size.
  const { width, height } = edit.plan.mode === "edit" ? edit.plan : video;
  const size = width === null || height === null ? null : { width, height };

  const ask = async (material: ReviewMaterial, cwd: string): Promise<Reviewed> => {
    const { engine } = material;
    const answer = await callEngine(deps, understanding.callContext("rvs", batch, video, params), {
      engine,
      prompt: buildReviewPrompt({ edit, material, size, checkHook: params.rvs.checkHookFirst3Sec, transcript: getTranscript(deps.db, video.id)?.text ?? null }),
      schema: ReviewAnswerSchema,
      jsonSchema: REVIEW_JSON_SCHEMA,
      timeoutMs: engine === "claude-cli" ? CLAUDE_TIMEOUT_MS : geminiMediaTimeoutMs(lengthMs),
      modelHint: null,
      cwd,
      ...(engine === "claude-cli" ? { allowRead: true } : {}),
      signal,
    });
    return { engine, answer };
  };

  const askClaude = async (): Promise<Reviewed> => {
    const folder = path.join(mediaDirs(deps.dataDir, params.loader.stagingDir).work, video.id, `review-${edit.attempt}`);
    await mkdir(folder, { recursive: true });
    const taken = await extractFramesAt(deps.run, await toolPath(deps, "ffmpeg"), clip, folder, reviewFrameTimes(lengthMs), signal);
    // Past the last picture FFmpeg reports success and writes nothing.
    const onDisk = await Promise.all(taken.map((f) => deps.fileExists(path.join(folder, f.name))));
    const frames = taken.filter((_, i) => onDisk[i]);
    if (frames.length === 0) throw new MediaError("FFmpeg could not take any still frames from this clip.");
    return ask({ engine: "claude-cli", frames }, folder);
  };

  const report = await understanding.engineReport();
  const choice = chooseEngine(params.rvs.assignedEngine, understanding.usable(report));
  if (choice.fallbackReason !== null) log("rvs", "warn", "warning", choice.fallbackReason, video.id);
  try {
    if (choice.engine === "antigravity-cli") {
      try {
        return await ask({ engine: "antigravity-cli", fileName: path.basename(clip) }, path.dirname(clip));
      } catch (err) {
        if (signal.aborted || !(err instanceof EngineSetupError)) throw err;
        understanding.markGeminiDown("rvs", report, err, video.id);
      }
    }
    return await askClaude();
  } catch (err) {
    if (signal.aborted) throw err;
    if (err instanceof EngineSetupError || err instanceof EngineFailedError || err instanceof MediaError) return { engine: null, reason: err.message };
    throw err;
  }
}

/** Makes the edit its review asked for. Returns false when that failed and the earlier edit stays. */
async function editAgain(tools: EditorTools, { video, batch, params }: ReviewJob, edit: StoredEdit, review: EditReview, signal: AbortSignal): Promise<boolean> {
  const { deps, log } = tools;
  const { change, problems } = review;
  const { result } = edit;
  if (change === null || result === null || edit.outputPath === null) throw new Error("The review asked for another edit without saying which.");

  // Timing that could not be had for this edit is not asked for again.
  const leftOut = captionNotes(result);
  const captions = change.captions && leftOut.length > 0 && storedSpeechLines(deps.db, video.id) === null ? { lines: null, notes: leftOut } : change.captions;
  try {
    await makeEdit(tools, { video, batch, params, trim: change.trim, startAtMs: change.startAtMs, captions, maxLengthMs: params.rvs.maxDurationSec * 1000, reason: reEditReason(problems) }, signal);
    return true;
  } catch (err) {
    if (signal.aborted || err instanceof QuotaError || err instanceof BudgetExhaustedError || err instanceof SignInLostError) throw err;
    const now = deps.now();
    const made = { outputPath: edit.outputPath, result: { ...result, notes: [...result.notes.slice(0, MAX_NOTES - 1), RE_EDIT_FAILED_NOTE] } };
    inTransaction(deps.db, () => {
      setEditResult(deps.db, edit.id, made, now);
      setEditReview(deps.db, edit.id, { ...review, outcome: "failed", change: null, at: now.toISOString() }, now);
    });
    log("editor", "error", "failed", err instanceof Error ? err.message : String(err), video.id);
    log("rvs", "warn", "warning", "The re-edit failed, so the last good edit is used.", video.id);
    return false;
  }
}

/** Says so when a clip still waits for a review that this batch will not make any more. */
export function closeOpenReview(db: Db, videoId: string, batchId: string, now: Date): void {
  const edit = finalEdit(db, videoId, batchId);
  if (edit === null || edit.review !== null) return;
  setEditReview(db, edit.id, { outcome: "unreviewed", engine: null, problems: [], change: null, at: now.toISOString() }, now);
}

/** The review stage for one video. */
export async function runReview(tools: EditorTools, job: ReviewJob, signal: AbortSignal): Promise<void> {
  const { deps, log } = tools;
  const { video, batch, params } = job;
  const { db } = deps;
  await cleanUpInterrupted(tools, video, batch, params);

  // Each turn ends the job or leaves a newer edit; the number of re-edits is limited.
  for (;;) {
    const edit = finalEdit(db, video.id, batch.id);
    if (edit === null) throw new MediaError("There is no edit of this video to review.");
    // The job can run again when the app closed right after the review was stored.
    if (edit.review !== null && edit.review.outcome !== "revise") return;

    const store = (review: Omit<EditReview, "at">): EditReview => {
      const now = deps.now();
      const full = { ...review, at: now.toISOString() };
      setEditReview(db, edit.id, full, now);
      return full;
    };

    if (!params.rvs.enabled) {
      store({ outcome: "off", engine: null, problems: [], change: null });
      log("rvs", "info", "done", "Review is off, so the clip goes on.", video.id);
      return;
    }

    let sentBack = edit.review;
    if (sentBack === null) {
      log("rvs", "info", "started", `Reviewing ${video.originalName}.`, video.id);
      let engine: EngineId | null = null;
      let judgement = checkLength(edit, params.rvs);
      if (judgement === null) {
        const reviewed = await askForReview(tools, job, edit, signal);
        if (reviewed.engine === null) {
          store({ outcome: "unreviewed", engine: null, problems: [], change: null });
          log("rvs", "warn", "warning", `This clip could not be reviewed: ${reviewed.reason}`, video.id);
          return;
        }
        engine = reviewed.engine;
        judgement = judge(edit, reviewed.answer, params.rvs);
      }

      const { passed, problems, change } = judgement;
      if (passed) {
        store({ outcome: "passed", engine, problems, change: null });
        log("rvs", "info", "done", "Review passed.", video.id);
        return;
      }
      if (change === null || countReEdits(db, video.id, batch.id) >= params.rvs.maxRevisionLoops) {
        store({ outcome: "failed", engine, problems, change: null });
        log("rvs", "warn", "warning", `Review found a problem: ${problemText(problems)}`, video.id);
        return;
      }
      sentBack = store({ outcome: "revise", engine, problems, change });
      log("rvs", "info", "progress", `Sent back for another edit: ${reEditReason(problems)}`, video.id);
    }
    if (!(await editAgain(tools, job, edit, sentBack, signal))) return;
  }
}
