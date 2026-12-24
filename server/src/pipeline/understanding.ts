import { mkdir } from "node:fs/promises";
import path from "node:path";
import { MediaUnderstandingSchema, type Batch, type BotId, type BotParamsMap, type EngineReport, type MediaUnderstanding, type Transcript } from "@powsy/shared";
import { CANNOT_HEAR, UNDERSTAND_JSON_SCHEMA, claudeFramesPrompt, geminiUnderstandPrompt } from "../bots/understand.js";
import { NOT_SIGNED_IN } from "../engines/cli.js";
import { EngineFailedError, EngineSetupError, SignInLostError, callEngine, type CallContext } from "../engines/engineCalls.js";
import { extractFrames } from "../media/ffmpeg.js";
import { mediaDirs } from "../media/paths.js";
import { getTranscript, saveTranscript, type StoredVideo } from "../media/videos.js";
import { isGeminiLost } from "./geminiUse.js";
import { toolPath, type PipelineDeps, type StageLog } from "./stage.js";

/*
 * What the bots that ask an AI engine about a video share: which engines can be used
 * right now, how a call is made for a bot, and what the video shows and says.
 */

const FRAME_COUNT = 6;

/** Measured on 2026-12-21: 14 s took agy 120 s, 58 s took 157 s. Generous on purpose. */
export function geminiMediaTimeoutMs(durationMs: number | null): number {
  return Math.min(15 * 60_000, 180_000 + 6 * (durationMs ?? 60_000));
}

export class Understanding {
  /**
   * The engine report on which a real Gemini call failed to start (agy missing, paid
   * credits not confirmed off). Gemini is skipped while that report is the latest; the
   * next engine check makes a new report, so fixing it and pressing Check again turns
   * Gemini back on.
   */
  private geminiDownOn: EngineReport | null = null;

  constructor(
    private readonly deps: PipelineDeps,
    private readonly log: StageLog,
  ) {}

  /** Throws SignInLostError when a check found Gemini signed out after the work began with it. */
  async engineReport(): Promise<EngineReport> {
    const report = this.deps.engines.latest() ?? (await this.deps.engines.run({ deep: false }));
    if (isGeminiLost(this.deps.db, this.deps.engines.accounts())) throw new SignInLostError(NOT_SIGNED_IN, "antigravity-cli", false);
    return report;
  }

  /** The report as the pipeline should use it: Gemini off if it already failed to start on this one. */
  usable(report: EngineReport): EngineReport {
    if (this.geminiDownOn !== report) return report;
    return { ...report, engines: { ...report.engines, "antigravity-cli": false }, transcription: false };
  }

  markGeminiDown(bot: BotId, report: EngineReport, err: EngineSetupError, videoId: string): void {
    this.geminiDownOn = report;
    this.log(
      bot,
      "warn",
      "warning",
      `Gemini couldn't start: ${err.message} Claude does this work until it's fixed. Fix it on the AI Engines card, then press Check again.`,
      videoId,
    );
  }

  callContext(bot: BotId, batch: Batch, video: StoredVideo, params: BotParamsMap): CallContext {
    return {
      batchId: batch.id,
      bot,
      videoId: video.id,
      maxRetries: params.manager.maxRetriesPerBot,
      onRetry: (m) => {
        this.log(bot, "warn", "warning", m, video.id);
      },
    };
  }

  /** Learns what the video shows and says, once per video. Gemini if ready, else Claude on frames. */
  async understand(bot: BotId, video: StoredVideo, batch: Batch, params: BotParamsMap, report: EngineReport, signal: AbortSignal): Promise<Transcript> {
    const existing = getTranscript(this.deps.db, video.id);
    if (existing !== null) return existing;
    const ctx = this.callContext(bot, batch, video, params);
    const save = (source: Transcript["source"], u: MediaUnderstanding): Transcript => {
      saveTranscript(this.deps.db, video.id, source, u, this.deps.now());
      const t = getTranscript(this.deps.db, video.id);
      if (t === null) throw new Error("The transcript was not saved.");
      return t;
    };

    if (this.usable(report).transcription) {
      this.log(bot, "info", "progress", "Gemini is watching and listening to the video.", video.id);
      const tries: { file: string; kind: "video" | "audio" }[] = [{ file: video.storedPath, kind: "video" }];
      if (video.audioPath !== null) tries.push({ file: video.audioPath, kind: "audio" });
      for (const t of tries) {
        let u: MediaUnderstanding;
        try {
          u = await this.listen(ctx, t, video.durationMs, signal);
        } catch (err) {
          // Quota, budget, a lost sign-in and stop requests still end the job; only a Gemini
          // that can't start or keeps failing hands the video to Claude's frames.
          if (err instanceof EngineSetupError) {
            this.markGeminiDown(bot, report, err, video.id);
          } else if (err instanceof EngineFailedError) {
            this.log(bot, "warn", "warning", `Gemini failed on this video (${err.message}). Claude will look at still frames instead, so speech is missed.`, video.id);
          } else {
            throw err;
          }
          break;
        }
        if (u.transcript.trim() !== CANNOT_HEAR) {
          this.log(bot, "info", "progress", u.transcript.length > 0 ? `Heard ${u.transcript.length} characters of speech (${u.language}).` : "No speech in this video.", video.id);
          return save("antigravity-cli", u);
        }
        this.log(bot, "warn", "warning", `Gemini could not hear the ${t.kind} file.`, video.id);
      }
    } else {
      this.log(bot, "warn", "warning", "Gemini isn't ready, so Claude will look at still frames. It can't hear speech; add a note to the video to help.", video.id);
    }

    const frameDir = path.join(mediaDirs(this.deps.dataDir, params.loader.stagingDir).work, video.id, "frames");
    await mkdir(frameDir, { recursive: true });
    const frames = await extractFrames(this.deps.run, await toolPath(this.deps, "ffmpeg"), video.storedPath, frameDir, video.durationMs, FRAME_COUNT, signal);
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
  private listen(ctx: CallContext, t: { file: string; kind: "video" | "audio" }, durationMs: number | null, signal: AbortSignal): Promise<MediaUnderstanding> {
    return callEngine(this.deps, ctx, {
      engine: "antigravity-cli",
      prompt: geminiUnderstandPrompt(path.basename(t.file), t.kind),
      schema: MediaUnderstandingSchema,
      jsonSchema: UNDERSTAND_JSON_SCHEMA,
      timeoutMs: geminiMediaTimeoutMs(durationMs),
      modelHint: null,
      cwd: path.dirname(t.file),
      signal,
    });
  }
}
