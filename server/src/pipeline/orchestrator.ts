import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  BOT_REGISTRY,
  PLATFORMS,
  type Batch,
  type BatchStage,
  type BotParamsMap,
  type ClaudeHandoffPayload,
  type EngineCheckId,
  type EngineReport,
  type Platform,
  type PostingParams,
} from "@powsy/shared";
import { appendLog } from "../db/botLog.js";
import { buildHandoff, type HandoffItem } from "../bots/posting.js";
import { auditBatch, type AuditEdit } from "../bots/manager.js";
import { allocateSlots } from "../bots/scheduler.js";
import {
  CaptionDraftSchema,
  buildCaptionPrompt,
  buildRewritePrompt,
  captionJsonSchema,
  finalizeCaptions,
  type CaptionDraft,
} from "../bots/seo.js";
import { EngineSetupError, callEngine, chooseEngine } from "../engines/engineCalls.js";
import { watermarkProblem } from "../editing/watermark.js";
import { extractAudio } from "../media/ffmpeg.js";
import { finalClipPath, finalEdit } from "../media/edits.js";
import { mediaDirs } from "../media/paths.js";
import { MediaError, probeFile } from "../media/probe.js";
import {
  captionsFor,
  getVideo,
  listVideos,
  saveCaption,
  setVideoAudio,
  setVideoStatus,
  type StoredVideo,
} from "../media/videos.js";
import { RequestError } from "../requestError.js";
import { loadAppSettings } from "../settings/appSettings.js";
import { loadAllBotParams, loadBotSettings } from "../settings/botSettings.js";
import { batchVideoIds, createBatch, getBatch, setBatchAudit, setBatchProgress } from "./batches.js";
import { runEditor } from "./editorStage.js";
import { hasUnfinishedWork, pauseIfGeminiLost, setCountsOnGemini } from "./geminiUse.js";
import { clearHold, holdMessage, loadHold, sameHold } from "./hold.js";
import { occupiedSlots, postsForVideos, upsertPlannedPost, markHanded } from "./posts.js";
import { enqueueJob, jobsForBatch, videosWithActiveJobs, type Job } from "./queue.js";
import { closeOpenReview, runReview } from "./reviewStage.js";
import { captionNotes } from "./speechLines.js";
import { toolPath, type PipelineDeps, type StageLog } from "./stage.js";
import { Understanding } from "./understanding.js";

/*
 * Runs a batch through the stages loader -> editor -> rvs -> seo -> scheduler ->
 * manager. Each stage is a set of jobs; when the last one ends the next stage is
 * queued (run-all) or the batch waits for Continue (step-by-step).
 */

/** A problem the API reports to the user as-is. */
export class PipelineRequestError extends RequestError {
  constructor(status: 400 | 404 | 409, message: string) {
    super(status, message);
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

/** The engine checks that can keep Claude from working. */
const CLAUDE_CHECKS: ReadonlySet<EngineCheckId> = new Set(["api-keys-env", "claude-installed", "claude-login", "claude-extra-usage"]);
/** The ones that keep work from being billed apart from the plans. Each says itself what to do. */
const BILLING_CHECKS: ReadonlySet<EngineCheckId> = new Set(["api-keys-env", "claude-extra-usage"]);

const PER_VIDEO: ReadonlySet<BatchStage> = new Set(["loader", "editor", "rvs", "seo"]);

export function enabledPlatforms(posting: PostingParams): Platform[] {
  return PLATFORMS.filter((p) => posting.platforms[p].enabled);
}

export class Pipeline {
  private readonly understanding: Understanding;

  constructor(private readonly deps: PipelineDeps) {
    this.understanding = new Understanding(deps, this.log);
  }

  private readonly log: StageLog = (bot, level, kind, message, videoId = null) => {
    appendLog(this.deps.db, { bot, level, kind, message, videoId }, this.deps.now());
  };

  /* ---------- Batches ---------- */

  private refuseDuringHold(): void {
    const hold = loadHold(this.deps.db, this.deps.now());
    if (hold !== null) throw new PipelineRequestError(409, `${holdMessage(hold)} Press Resume first.`);
  }

  /** A new check, not the last one: a sign-in can be lost, and usage credits turned on, at any time. */
  private async checkBeforeWork(): Promise<EngineReport> {
    const report = await this.deps.engines.run({ deep: false });
    await this.deps.claudeUsage.ensure();
    return this.deps.engines.latest() ?? report;
  }

  async startBatch(requested: readonly string[] | undefined): Promise<Batch> {
    const { db } = this.deps;
    this.refuseDuringHold();
    const report = await this.checkBeforeWork();
    const billed = report.checks.find((c) => c.status === "fail" && BILLING_CHECKS.has(c.id));
    if (billed !== undefined) throw new PipelineRequestError(409, `${billed.detail} ${billed.fix ?? ""}`.trim());
    if (!report.ready) throw new PipelineRequestError(409, "The engine check found problems. Fix them on the AI Engines card, then run again.");

    // Before the hold and the videos are looked at: from there on nothing may wait, or two
    // starts at once could both take the same video.
    const editor = loadBotSettings(db, "editor").params;
    const watermark = editor.enabled && editor.watermarkPath !== null ? await watermarkProblem(editor.watermarkPath) : null;
    if (watermark !== null) throw new PipelineRequestError(409, watermark);

    // Work can have been paused while the checks ran.
    this.refuseDuringHold();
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
    if (!hasUnfinishedWork(db)) setCountsOnGemini(db, report.engines["antigravity-cli"], now);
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

  /**
   * Resume: ends the hold once a new check finds Claude ready. After a pause for Gemini it may
   * still be signed out; Claude then does its work, as whenever Gemini isn't ready. After a
   * pause for Claude, a Gemini that was lost too pauses the work again, because nobody was told
   * of it yet. Wake the worker after it.
   */
  async releaseHold(): Promise<void> {
    const { db } = this.deps;
    const hold = loadHold(db, this.deps.now());
    if (hold === null) return;
    const report = await this.checkBeforeWork();
    if (!report.engines["claude-cli"]) {
      const problem = report.checks.find((c) => c.status === "fail" && CLAUDE_CHECKS.has(c.id));
      throw new PipelineRequestError(409, `Claude isn't ready, so work stays paused. ${problem?.detail ?? ""}`.trim());
    }

    const current = loadHold(db, this.deps.now());
    // Another tab pressed Resume as well.
    if (current === null) return;
    if (!sameHold(hold, current)) throw new PipelineRequestError(409, "Work was paused again while the check ran. Press Resume again when you are ready.");
    if (current.engine === "antigravity-cli") setCountsOnGemini(db, report.engines["antigravity-cli"], this.deps.now());
    clearHold(db);
    if (pauseIfGeminiLost(db, this.deps.engines.accounts(), this.deps.now())) return;
    this.log("system", "info", null, "Work goes on.");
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
    if (batch === null) return;
    if (job.bot === "rvs" && job.state === "failed" && job.videoId !== null) closeOpenReview(this.deps.db, job.videoId, batch.id, this.deps.now());
    const openJobs = jobsForBatch(this.deps.db, batch.id).filter((j) => j.state === "queued" || j.state === "running" || j.state === "parked");
    if (batch.state === "failed" && openJobs.length === 0) {
      // A stopped batch never gets to its review stage.
      for (const videoId of batchVideoIds(this.deps.db, batch.id)) closeOpenReview(this.deps.db, videoId, batch.id, this.deps.now());
    }
    if (batch.state !== "running" || batch.stage !== job.bot) return;
    const open = openJobs.some((j) => j.bot === batch.stage);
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
        return runEditor({ deps: this.deps, log: this.log, understanding: this.understanding }, this.mustGetVideo(job.videoId), batch, params, signal);
      case "rvs":
        return runReview({ deps: this.deps, log: this.log, understanding: this.understanding }, { video: this.mustGetVideo(job.videoId), batch, params }, signal);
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

  private async runLoader(video: StoredVideo, params: BotParamsMap, signal: AbortSignal): Promise<void> {
    const { db } = this.deps;
    this.log("loader", "info", "started", `Checking ${video.originalName}.`, video.id);
    setVideoStatus(db, video.id, "processing", this.deps.now());
    if (!(await this.deps.fileExists(video.storedPath))) throw new MediaError(`The file for ${video.originalName} is missing.`);
    const info = await probeFile(this.deps.run, await toolPath(this.deps, "ffprobe"), video.storedPath, signal);

    if (params.loader.autoExtractAudio) {
      if (!info.hasAudio) {
        this.log("loader", "warn", "warning", "This video has no sound track, so there is nothing to hear.", video.id);
      } else if (video.audioPath === null || !(await this.deps.fileExists(video.audioPath))) {
        const dirs = mediaDirs(this.deps.dataDir, params.loader.stagingDir);
        await mkdir(dirs.audio, { recursive: true });
        const out = path.join(dirs.audio, `${video.id}.wav`);
        await extractAudio(this.deps.run, await toolPath(this.deps, "ffmpeg"), video.storedPath, out, info.durationMs, signal);
        setVideoAudio(db, video.id, out, this.deps.now());
        this.log("loader", "info", "progress", "Audio pulled out (16 kHz mono WAV).", video.id);
      }
    }
    this.log("loader", "info", "done", `${video.originalName} is ready for captions.`, video.id);
  }

  private async runSeo(video: StoredVideo, batch: Batch, params: BotParamsMap, signal: AbortSignal): Promise<void> {
    const { db } = this.deps;
    this.log("seo", "info", "started", `Writing captions for ${video.originalName}.`, video.id);
    const report = await this.understanding.engineReport();
    const transcript = await this.understanding.understand("seo", video, batch, params, report, signal);

    const platforms = enabledPlatforms(params.posting);
    const affiliate = batch.affiliateMode ? params.seo.affiliate : null;
    // usable() again: understanding may just have found that Gemini can't start.
    const choice = chooseEngine(params.seo.assignedEngine, this.understanding.usable(report));
    if (choice.fallbackReason !== null) this.log("seo", "warn", "warning", choice.fallbackReason, video.id);
    let engine = choice.engine;

    const quietDir = path.join(mediaDirs(this.deps.dataDir, params.loader.stagingDir).work, "engine-cwd");
    await mkdir(quietDir, { recursive: true });
    const prompt = buildCaptionPrompt({ params: params.seo, platforms, transcript, note: video.note, affiliate });
    const ctx = this.understanding.callContext("seo", batch, video, params);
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
        this.understanding.markGeminiDown("seo", report, err, video.id);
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
    const edits: AuditEdit[] = [];
    for (const v of videos) {
      const edit = finalEdit(db, v.id, batch.id);
      if (!(await this.deps.fileExists(finalClipPath(db, v, batch.id)))) missing.add(v.id);
      if (edit === null) continue;
      const { result } = edit;
      const uncaptioned = result !== null && result.captionsWanted && !result.captionsBurned;
      edits.push({ videoId: v.id, review: edit.review, captionsMissing: uncaptioned ? captionNotes(result).join(" ") : null });
    }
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
      edits,
      rvsStrictness: params.rvs.strictness,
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
      return [{ platform: p.platform, filePath: finalClipPath(db, video, batch.id), caption: caption.caption, hashtags: caption.hashtags, scheduledAtUtc: p.scheduledAtUtc, visibility: p.visibility ?? params.posting.defaultVisibility }];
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
