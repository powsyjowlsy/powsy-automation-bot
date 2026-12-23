import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  BOT_REGISTRY,
  MediaUnderstandingSchema,
  PLATFORMS,
  type Batch,
  type BatchStage,
  type BotParamsMap,
  type ClaudeHandoffPayload,
  type EngineReport,
  type LogLevel,
  type LogSource,
  type MediaUnderstanding,
  type Platform,
  type PostingParams,
  type Transcript,
} from "@powsy/shared";
import { appendLog, type StoredKind } from "../db/botLog.js";
import { buildHandoff, type HandoffItem } from "../bots/posting.js";
import { auditBatch } from "../bots/manager.js";
import { allocateSlots } from "../bots/scheduler.js";
import {
  CaptionDraftSchema,
  buildCaptionPrompt,
  buildRewritePrompt,
  captionJsonSchema,
  finalizeCaptions,
  type CaptionDraft,
} from "../bots/seo.js";
import { CANNOT_HEAR, UNDERSTAND_JSON_SCHEMA, claudeFramesPrompt, geminiUnderstandPrompt } from "../bots/understand.js";
import type { EngineMonitor } from "../engines/detect.js";
import { EngineFailedError, EngineSetupError, callEngine, chooseEngine, type CallContext, type EngineCallDeps } from "../engines/engineCalls.js";
import { extractAudio, extractFrames } from "../media/ffmpeg.js";
import { mediaDirs } from "../media/paths.js";
import { createEdit, finalEdit, setEditReview } from "../media/edits.js";
import { MediaError, probeFile } from "../media/probe.js";
import {
  captionsFor,
  getTranscript,
  getVideo,
  listVideos,
  saveCaption,
  saveTranscript,
  setVideoAudio,
  setVideoStatus,
  type StoredVideo,
} from "../media/videos.js";
import { loadAppSettings } from "../settings/appSettings.js";
import { loadAllBotParams } from "../settings/botSettings.js";
import { batchVideoIds, createBatch, getBatch, setBatchAudit, setBatchProgress } from "./batches.js";
import { occupiedSlots, postsForVideos, upsertPlannedPost, markHanded } from "./posts.js";
import { enqueueJob, jobsForBatch, videosWithActiveJobs, type Job } from "./queue.js";

/*
 * Runs a batch through the stages loader -> editor -> rvs -> seo -> scheduler ->
 * manager. Each stage is a set of jobs; when the last one ends the next stage is
 * queued (run-all) or the batch waits for Continue (step-by-step). For now the
 * editor and rvs jobs keep every clip as it is.
 */

export interface PipelineDeps extends EngineCallDeps {
  readonly dataDir: string;
  readonly fileExists: (file: string) => Promise<boolean>;
  readonly engines: EngineMonitor;
}

/** A problem the API reports to the user as-is. */
export class PipelineRequestError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "PipelineRequestError";
  }
}

const NEXT_STAGE: Readonly<Record<BatchStage, BatchStage>> = {
  loader: "editor",
  editor: "rvs",
  rvs: "seo",
  seo: "scheduler",
  scheduler: "manager",
  manager: "finished",
  finished: "finished",
};

const PER_VIDEO: ReadonlySet<BatchStage> = new Set(["loader", "editor", "rvs", "seo"]);
const FRAME_COUNT = 6;

export function enabledPlatforms(posting: PostingParams): Platform[] {
  return PLATFORMS.filter((p) => posting.platforms[p].enabled);
}

export class Pipeline {
  /**
   * The engine report on which a real Gemini call failed to start (not signed in, agy
   * missing, paid credits not confirmed off). Gemini is skipped while that report is the
   * latest; the next engine check makes a new report, so fixing it and pressing Check
   * again turns Gemini back on.
   */
  private geminiDownOn: EngineReport | null = null;

  constructor(private readonly deps: PipelineDeps) {}

  /** The report as the pipeline should use it: Gemini off if it already failed to start on this one. */
  private usable(report: EngineReport): EngineReport {
    if (this.geminiDownOn !== report) return report;
    return { ...report, engines: { ...report.engines, "antigravity-cli": false }, transcription: false };
  }

  private markGeminiDown(report: EngineReport, err: EngineSetupError, videoId: string): void {
    this.geminiDownOn = report;
    this.log(
      "seo",
      "warn",
      "warning",
      `Gemini couldn't start: ${err.message} Claude does this work until it's fixed. Fix it on the AI Engines card, then press Check again.`,
      videoId,
    );
  }

  /** `kind` null writes a note: a line that changes no bot's state. */
  private log(bot: LogSource, level: LogLevel, kind: StoredKind | null, message: string, videoId: string | null = null): void {
    appendLog(this.deps.db, { bot, level, kind, message, videoId }, this.deps.now());
  }

  private async engineReport(): Promise<EngineReport> {
    return this.deps.engines.latest() ?? (await this.deps.engines.run({ deep: false }));
  }

  /* ---------- Batches ---------- */

  async startBatch(requested: readonly string[] | undefined): Promise<Batch> {
    const { db } = this.deps;
    const report = await this.engineReport();
    const keys = report.checks.find((c) => c.id === "api-keys-env");
    if (keys?.status === "fail") throw new PipelineRequestError(409, `${keys.detail} ${keys.fix ?? ""}`.trim());
    if (!report.ready) throw new PipelineRequestError(409, "The engine check found problems. Fix them on the AI Engines card, then run again.");

    const busy = videosWithActiveJobs(db);
    let videoIds: string[];
    if (requested === undefined) {
      videoIds = listVideos(db)
        .filter((v) => v.status === "queued" && !busy.has(v.id))
        .reverse()
        .map((v) => v.id);
      if (videoIds.length === 0) throw new PipelineRequestError(409, "No videos are waiting. Drop some videos in first.");
    } else {
      videoIds = [...new Set(requested)];
      for (const id of videoIds) {
        const v = getVideo(db, id);
        if (v === null) throw new PipelineRequestError(404, `No video with id ${id}.`);
        if (busy.has(id)) throw new PipelineRequestError(409, `${v.originalName} is already in a running batch.`);
        if (v.status === "posted") throw new PipelineRequestError(409, `${v.originalName} is already posted.`);
      }
    }

    const params = loadAllBotParams(db);
    if (enabledPlatforms(params.posting).length === 0) throw new PipelineRequestError(400, "Turn on at least one platform in Posting settings.");
    const now = this.deps.now();
    // A video picked again after it failed starts over, so the Loader takes it.
    const retried = videoIds.map((v) => getVideo(db, v)).filter((v): v is StoredVideo => v?.status === "failed");
    for (const v of retried) setVideoStatus(db, v.id, "queued", now);
    const id = createBatch(db, { videoIds, manager: params.manager, affiliateMode: loadAppSettings(db).affiliateMode }, now);
    for (const v of retried) this.log("loader", "info", "queued", `${v.originalName} failed before; trying it again.`, v.id);
    this.log("manager", "info", "started", `Batch started with ${videoIds.length} video${videoIds.length === 1 ? "" : "s"} (${params.manager.executionMode}, AI call budget ${params.manager.maxCliCallsPerBatch}).`);
    this.enqueueStage(id, "loader");
    return this.mustGetBatch(id);
  }

  continueBatch(id: string): Batch {
    const batch = this.mustGetBatch(id);
    if (batch.state !== "waiting") throw new PipelineRequestError(409, "This batch is not waiting for Continue.");
    setBatchProgress(this.deps.db, id, batch.stage, "running", this.deps.now());
    this.enqueueStage(id, batch.stage);
    return this.mustGetBatch(id);
  }

  mustGetBatch(id: string): Batch {
    const batch = getBatch(this.deps.db, id);
    if (batch === null) throw new PipelineRequestError(404, "No such batch.");
    return batch;
  }

  private enqueueStage(batchId: string, stage: BatchStage): void {
    const { db } = this.deps;
    const now = this.deps.now();
    if (stage === "finished") {
      setBatchProgress(db, batchId, "finished", "done", now);
      return;
    }
    setBatchProgress(db, batchId, stage, "running", now);
    if (PER_VIDEO.has(stage)) {
      const live = batchVideoIds(db, batchId).filter((v) => getVideo(db, v)?.status !== "failed");
      if (live.length === 0) {
        setBatchProgress(db, batchId, stage, "failed", now, "Every video in this batch failed. See the Bot log.");
        this.log("manager", "error", "failed", "Every video in this batch failed, so the batch stopped.");
        return;
      }
      for (const videoId of live) {
        enqueueJob(db, { bot: stage, videoId, batchId }, now);
        this.log(stage, "info", "queued", "Queued.", videoId);
      }
    } else {
      enqueueJob(db, { bot: stage, videoId: null, batchId }, now);
      this.log(stage, "info", "queued", "Queued.");
    }
  }

  /** Called after every job ends. Moves the batch on once its stage has no open jobs. */
  afterJob(job: Job): void {
    if (job.batchId === null) return;
    const batch = getBatch(this.deps.db, job.batchId);
    if (batch === null || batch.state !== "running" || batch.stage !== job.bot) return;
    const open = jobsForBatch(this.deps.db, batch.id).some((j) => j.bot === batch.stage && (j.state === "queued" || j.state === "running" || j.state === "parked"));
    if (open) return;
    const next = NEXT_STAGE[batch.stage];
    if (next === "finished") {
      setBatchProgress(this.deps.db, batch.id, "finished", "done", this.deps.now());
      this.log("manager", "info", "done", "Batch finished. Open the audit, then Hand to Claude.");
    } else if (batch.executionMode === "step-by-step") {
      setBatchProgress(this.deps.db, batch.id, next, "waiting", this.deps.now());
      this.log("manager", "info", "progress", `${BOT_REGISTRY[batch.stage].name} is done. Press Continue to start ${BOT_REGISTRY[next].name}.`);
    } else {
      this.enqueueStage(batch.id, next);
    }
  }

  /** A job ended for good without success. */
  onJobFailed(job: Job, message: string, stopBatch: boolean): void {
    const now = this.deps.now();
    if (job.videoId !== null) setVideoStatus(this.deps.db, job.videoId, "failed", now);
    this.log(job.bot, "error", "failed", message, job.videoId);
    if (job.batchId !== null && (stopBatch || job.videoId === null)) {
      const batch = getBatch(this.deps.db, job.batchId);
      if (batch !== null) setBatchProgress(this.deps.db, batch.id, batch.stage, "failed", now, message);
    }
  }

  /* ---------- Jobs ---------- */

  async runJob(job: Job, signal: AbortSignal): Promise<void> {
    if (job.batchId === null) throw new Error("Jobs without a batch are not used in this version.");
    const batch = this.mustGetBatch(job.batchId);
    const params = loadAllBotParams(this.deps.db);
    switch (job.bot) {
      case "loader":
        return this.runLoader(this.mustGetVideo(job.videoId), params, signal);
      case "editor":
        this.runEditor(this.mustGetVideo(job.videoId), batch, params);
        return;
      case "rvs":
        this.runReview(this.mustGetVideo(job.videoId), batch);
        return;
      case "seo":
        return this.runSeo(this.mustGetVideo(job.videoId), batch, params, signal);
      case "scheduler":
        this.runScheduler(batch, params);
        return;
      case "manager":
        return this.runManager(batch, params);
      default:
        throw new Error(`${BOT_REGISTRY[job.bot].name} has no job in this version.`);
    }
  }

  private mustGetVideo(id: string | null): StoredVideo {
    const v = id === null ? null : getVideo(this.deps.db, id);
    if (v === null) throw new MediaError("The video for this job no longer exists.");
    return v;
  }

  private async exe(name: string): Promise<string> {
    const found = await this.deps.findExecutable(name);
    if (found === null) throw new MediaError(`${name} is not installed. See the AI Engines card.`);
    return found;
  }

  private async runLoader(video: StoredVideo, params: BotParamsMap, signal: AbortSignal): Promise<void> {
    const { db } = this.deps;
    this.log("loader", "info", "started", `Checking ${video.originalName}.`, video.id);
    setVideoStatus(db, video.id, "processing", this.deps.now());
    if (!(await this.deps.fileExists(video.storedPath))) throw new MediaError(`The file for ${video.originalName} is missing.`);
    const info = await probeFile(this.deps.run, await this.exe("ffprobe"), video.storedPath, signal);

    if (params.loader.autoExtractAudio) {
      if (!info.hasAudio) {
        this.log("loader", "warn", "warning", "This video has no sound track, so there is nothing to hear.", video.id);
      } else if (video.audioPath === null || !(await this.deps.fileExists(video.audioPath))) {
        const dirs = mediaDirs(this.deps.dataDir, params.loader.stagingDir);
        await mkdir(dirs.audio, { recursive: true });
        const out = path.join(dirs.audio, `${video.id}.wav`);
        await extractAudio(this.deps.run, await this.exe("ffmpeg"), video.storedPath, out, info.durationMs, signal);
        setVideoAudio(db, video.id, out, this.deps.now());
        this.log("loader", "info", "progress", "Audio pulled out (16 kHz mono WAV).", video.id);
      }
    }
    this.log("loader", "info", "done", `${video.originalName} is ready for captions.`, video.id);
  }

  /** Keeps the clip as it is: an "original" edit that waits for review. */
  private runEditor(video: StoredVideo, batch: Batch, params: BotParamsMap): void {
    const { resolution, fps } = params.editor;
    createEdit(
      this.deps.db,
      {
        videoId: video.id,
        batchId: batch.id,
        state: "reviewing",
        plan: {
          version: 1,
          mode: "original",
          width: resolution.width,
          height: resolution.height,
          fps,
          trim: "off",
          startAtMs: 0,
          captions: null,
          keeps: [],
          sourceDurationMs: video.durationMs,
          cutCount: 0,
          cutMs: 0,
          reason: null,
        },
      },
      this.deps.now(),
    );
    this.log("editor", "info", "done", "Editing is off, so the clip goes on unchanged.", video.id);
  }

  /** Passes the edit without a review. */
  private runReview(video: StoredVideo, batch: Batch): void {
    const edit = finalEdit(this.deps.db, video.id, batch.id);
    if (edit !== null) {
      const now = this.deps.now();
      setEditReview(this.deps.db, edit.id, { outcome: "off", engine: null, problems: [], change: null, at: now.toISOString() }, now);
    }
    this.log("rvs", "info", "done", "Review is off, so the clip goes on.", video.id);
  }

  private callContext(batch: Batch, video: StoredVideo, params: BotParamsMap, signal: AbortSignal): CallContext & { signal: AbortSignal } {
    return {
      batchId: batch.id,
      bot: "seo",
      videoId: video.id,
      maxRetries: params.manager.maxRetriesPerBot,
      onRetry: (m) => {
        this.log("seo", "warn", "warning", m, video.id);
      },
      signal,
    };
  }

  /** Learns what the video shows and says, once per video. Gemini if ready, else Claude on frames. */
  private async understand(video: StoredVideo, batch: Batch, params: BotParamsMap, report: EngineReport, signal: AbortSignal): Promise<Transcript> {
    const existing = getTranscript(this.deps.db, video.id);
    if (existing !== null) return existing;
    const ctx = this.callContext(batch, video, params, signal);
    const seconds = (video.durationMs ?? 60_000) / 1000;
    const save = (source: Transcript["source"], u: MediaUnderstanding): Transcript => {
      saveTranscript(this.deps.db, video.id, source, u, this.deps.now());
      const t = getTranscript(this.deps.db, video.id);
      if (t === null) throw new Error("The transcript was not saved.");
      return t;
    };

    if (this.usable(report).transcription) {
      this.log("seo", "info", "progress", "Gemini is watching and listening to the video.", video.id);
      const tries: { file: string; kind: "video" | "audio" }[] = [{ file: video.storedPath, kind: "video" }];
      if (video.audioPath !== null) tries.push({ file: video.audioPath, kind: "audio" });
      for (const t of tries) {
        let u: MediaUnderstanding;
        try {
          u = await this.listen(ctx, t, seconds, signal);
        } catch (err) {
          // Quota, budget and stop requests still end the job; only a Gemini that can't
          // start or keeps failing hands the video to Claude's frames.
          if (err instanceof EngineSetupError) {
            this.markGeminiDown(report, err, video.id);
          } else if (err instanceof EngineFailedError) {
            this.log("seo", "warn", "warning", `Gemini failed on this video (${err.message}). Claude will look at still frames instead, so speech is missed.`, video.id);
          } else {
            throw err;
          }
          break;
        }
        if (u.transcript.trim() !== CANNOT_HEAR) {
          this.log("seo", "info", "progress", u.transcript.length > 0 ? `Heard ${u.transcript.length} characters of speech (${u.language}).` : "No speech in this video.", video.id);
          return save("antigravity-cli", u);
        }
        this.log("seo", "warn", "warning", `Gemini could not hear the ${t.kind} file.`, video.id);
      }
    } else {
      this.log("seo", "warn", "warning", "Gemini isn't ready, so Claude will look at still frames. It can't hear speech; add a note to the video to help.", video.id);
    }

    const frameDir = path.join(mediaDirs(this.deps.dataDir, params.loader.stagingDir).work, video.id, "frames");
    await mkdir(frameDir, { recursive: true });
    const frames = await extractFrames(this.deps.run, await this.exe("ffmpeg"), video.storedPath, frameDir, video.durationMs, FRAME_COUNT, signal);
    const u = await callEngine(this.deps, ctx, {
      engine: "claude-cli",
      prompt: claudeFramesPrompt(frames),
      schema: MediaUnderstandingSchema,
      jsonSchema: UNDERSTAND_JSON_SCHEMA,
      timeoutMs: 180_000,
      modelHint: null,
      cwd: frameDir,
      allowRead: true,
      signal,
    });
    return save("claude-frames", { ...u, transcript: "", language: "none" });
  }

  /** One Gemini pass over a video or WAV file, run from the file's own folder. */
  private listen(ctx: CallContext, t: { file: string; kind: "video" | "audio" }, seconds: number, signal: AbortSignal): Promise<MediaUnderstanding> {
    return callEngine(this.deps, ctx, {
      engine: "antigravity-cli",
      prompt: geminiUnderstandPrompt(path.basename(t.file), t.kind),
      schema: MediaUnderstandingSchema,
      jsonSchema: UNDERSTAND_JSON_SCHEMA,
      // Measured on 2026-12-21: 14 s took agy 120 s, 58 s took 157 s. Generous on purpose.
      timeoutMs: Math.min(15 * 60_000, 180_000 + 6000 * seconds),
      modelHint: null,
      cwd: path.dirname(t.file),
      signal,
    });
  }

  private async runSeo(video: StoredVideo, batch: Batch, params: BotParamsMap, signal: AbortSignal): Promise<void> {
    const { db } = this.deps;
    this.log("seo", "info", "started", `Writing captions for ${video.originalName}.`, video.id);
    const report = await this.engineReport();
    const transcript = await this.understand(video, batch, params, report, signal);

    const platforms = enabledPlatforms(params.posting);
    const affiliate = batch.affiliateMode ? params.seo.affiliate : null;
    // usable() again: understanding may just have found that Gemini can't start.
    const choice = chooseEngine(params.seo.assignedEngine, this.usable(report));
    if (choice.fallbackReason !== null) this.log("seo", "warn", "warning", choice.fallbackReason, video.id);
    let engine = choice.engine;

    const quietDir = path.join(mediaDirs(this.deps.dataDir, params.loader.stagingDir).work, "engine-cwd");
    await mkdir(quietDir, { recursive: true });
    const prompt = buildCaptionPrompt({ params: params.seo, platforms, transcript, note: video.note, affiliate });
    const ctx = this.callContext(batch, video, params, signal);
    const askOnce = (text: string): Promise<CaptionDraft> =>
      callEngine(this.deps, ctx, {
        engine,
        prompt: text,
        schema: CaptionDraftSchema,
        jsonSchema: captionJsonSchema(platforms),
        timeoutMs: engine === "claude-cli" ? 180_000 : 240_000,
        // A model name is per engine, so it only applies to the engine it was set for.
        modelHint: engine === params.seo.assignedEngine ? params.seo.modelHint : null,
        cwd: quietDir,
        signal,
      });
    const ask = async (text: string): Promise<CaptionDraft> => {
      try {
        return await askOnce(text);
      } catch (err) {
        if (!(err instanceof EngineSetupError) || engine !== "antigravity-cli") throw err;
        this.markGeminiDown(report, err, video.id);
        engine = "claude-cli";
        return askOnce(text);
      }
    };

    let result = finalizeCaptions(await ask(prompt), params.seo, platforms, affiliate);
    if (result.problems.length > 0) {
      this.log("seo", "warn", "warning", `Asking for a rewrite: ${result.problems.map((p) => `${p.platform}: ${p.message}`).join(" ")}`, video.id);
      const second = finalizeCaptions(await ask(buildRewritePrompt(prompt, result.problems)), params.seo, platforms, affiliate);
      // Keep the better of each platform's two tries.
      const captions = platforms
        .map((p) => second.captions.find((c) => c.platform === p) ?? result.captions.find((c) => c.platform === p))
        .filter((c) => c !== undefined);
      result = { captions, problems: second.problems.filter((p) => !captions.some((c) => c.platform === p.platform)) };
    }

    const now = this.deps.now();
    for (const c of result.captions) saveCaption(db, { videoId: video.id, ...c }, now);
    if (result.problems.length > 0) {
      setVideoStatus(db, video.id, "needs_review", now);
      this.log("seo", "warn", "warning", `Needs review: ${result.problems.map((p) => `${p.platform}: ${p.message}`).join(" ")}`, video.id);
    } else {
      setVideoStatus(db, video.id, "ready", now);
      this.log("seo", "info", "done", `Captions ready for ${result.captions.map((c) => c.platform).join(", ")}.`, video.id);
    }
  }

  private runScheduler(batch: Batch, params: BotParamsMap): void {
    const { db } = this.deps;
    const now = this.deps.now();
    const videos = batch.videoIds.map((id) => getVideo(db, id)).filter((v): v is StoredVideo => v !== null && v.status !== "failed");
    const platforms = enabledPlatforms(params.posting);
    this.log("scheduler", "info", "started", `Placing ${videos.length} video${videos.length === 1 ? "" : "s"} in ${params.scheduler.timezone}.`);
    const mine = new Set(videos.map((v) => v.id));
    const existing = occupiedSlots(db, mine).flatMap((p) => (p.scheduledAtUtc === null ? [] : [{ platform: p.platform, scheduledAtUtc: p.scheduledAtUtc }]));
    const plan = allocateSlots(params.scheduler, videos.map((v) => v.id), platforms, existing, now);
    let placed = 0;
    for (const r of plan) {
      if (r.scheduled) {
        placed++;
        for (const t of r.times) {
          upsertPlannedPost(db, { videoId: r.videoId, platform: t.platform, scheduledAtUtc: t.at, timezone: params.scheduler.timezone, localLabel: t.localLabel, visibility: params.posting.defaultVisibility, batchId: batch.id }, now);
        }
        this.log("scheduler", "info", "progress", `Set for ${r.times[0]?.localLabel ?? ""}.`, r.videoId);
      } else {
        for (const platform of platforms) {
          upsertPlannedPost(db, { videoId: r.videoId, platform, scheduledAtUtc: null, timezone: params.scheduler.timezone, localLabel: null, visibility: params.posting.defaultVisibility, batchId: batch.id }, now);
        }
        this.log("scheduler", "warn", "warning", r.reason, r.videoId);
      }
    }
    this.log("scheduler", placed === plan.length ? "info" : "warn", "done", `${placed} of ${plan.length} videos have posting times.`);
  }

  private async runManager(batch: Batch, params: BotParamsMap): Promise<void> {
    const { db } = this.deps;
    this.log("manager", "info", "started", "Checking the batch.");
    const videos = batch.videoIds.map((id) => getVideo(db, id)).filter((v): v is StoredVideo => v !== null);
    const missing = new Set<string>();
    for (const v of videos) if (!(await this.deps.fileExists(v.storedPath))) missing.add(v.id);
    const fresh = this.mustGetBatch(batch.id);
    const report = auditBatch({
      batchId: batch.id,
      now: this.deps.now(),
      manager: params.manager,
      seo: params.seo,
      scheduler: params.scheduler,
      platforms: enabledPlatforms(params.posting),
      affiliate: batch.affiliateMode ? params.seo.affiliate : null,
      videos,
      captions: videos.flatMap((v) => captionsFor(db, v.id)),
      posts: postsForVideos(db, videos.map((v) => v.id)),
      missingFiles: missing,
      cliCallsUsed: fresh.cliCallsUsed,
      cliCallsBudget: fresh.cliCallsBudget,
    });
    setBatchAudit(db, batch.id, report, this.deps.now());
    const blocking = report.findings.filter((f) => f.severity === "blocking").length;
    const warnings = report.findings.filter((f) => f.severity === "warning").length;
    this.log(
      "manager",
      report.ok ? "info" : "warn",
      report.ok ? "done" : "warning",
      report.ok
        ? `Audit passed${warnings > 0 ? ` with ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}. AI calls used: ${report.cliCallsUsed} of ${report.cliCallsBudget}.`
        : `Audit found ${blocking} problem${blocking === 1 ? "" : "s"} to fix before posting.`,
    );
  }

  /* ---------- Posting ---------- */

  /**
   * The posts Hand to Claude lists: planned, timed, on an enabled platform, with a video and a
   * caption. Mark as handed uses the same list, so it never marks a post that wasn't handed over.
   */
  private handoffPosts(batchId: string): { postIds: string[]; items: HandoffItem[]; params: BotParamsMap; batch: Batch } {
    const { db } = this.deps;
    const batch = this.mustGetBatch(batchId);
    if (batch.state !== "done" || batch.audit === null) throw new PipelineRequestError(409, "The batch hasn't finished its audit yet.");
    if (!batch.audit.ok) throw new PipelineRequestError(409, "The audit found blocking problems. Fix them and run the batch again.");
    const params = loadAllBotParams(db);
    const platforms = new Set(enabledPlatforms(params.posting));
    const postIds: string[] = [];
    const items = postsForVideos(db, batch.videoIds).flatMap((p) => {
      if (p.batchId !== batch.id || p.status !== "planned" || p.scheduledAtUtc === null || !platforms.has(p.platform)) return [];
      const video = getVideo(db, p.videoId);
      const caption = captionsFor(db, p.videoId).find((c) => c.platform === p.platform);
      if (video === null || caption === undefined) return [];
      postIds.push(p.id);
      return [{ platform: p.platform, filePath: video.storedPath, caption: caption.caption, hashtags: caption.hashtags, scheduledAtUtc: p.scheduledAtUtc, visibility: p.visibility ?? params.posting.defaultVisibility }];
    });
    return { postIds, items, params, batch };
  }

  handoff(batchId: string): ClaudeHandoffPayload {
    const { items, params, batch } = this.handoffPosts(batchId);
    if (items.length === 0) throw new PipelineRequestError(409, "Nothing is left to post from this batch.");
    return buildHandoff({
      generatedAt: this.deps.now(),
      timezone: params.scheduler.timezone,
      posting: params.posting,
      affiliate: batch.affiliateMode ? params.seo.affiliate : null,
      items,
    });
  }

  markHanded(batchId: string): number {
    const { postIds } = this.handoffPosts(batchId);
    const n = markHanded(this.deps.db, batchId, postIds, this.deps.now());
    this.log("posting", "info", "done", `${n} post${n === 1 ? "" : "s"} marked as handed to Claude.`);
    return n;
  }
}
