import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { DEFAULT_EDITOR, DEFAULT_LOADER, DEFAULT_MANAGER, type EditorParams, type EditPlan } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventsAfter } from "../src/db/botLog.js";
import { quietCuts } from "../src/editing/cuts.js";
import { createEdit, editsForVideo } from "../src/media/edits.js";
import { ingestUpload } from "../src/media/upload.js";
import { getTranscript, getVideo } from "../src/media/videos.js";
import { jobsForBatch, requeueInterruptedJobs } from "../src/pipeline/queue.js";
import { SpeechAnswerSchema, storedSpeechLines } from "../src/pipeline/speechLines.js";
import { Worker } from "../src/pipeline/worker.js";
import { saveBotSettings } from "../src/settings/botSettings.js";
import { PROBE_MP4, UNDERSTOOD, agyOk, createHarness, readyReport, result, type Call, type Harness } from "./harness.js";

const SPEECH = {
  heard: true,
  lines: [
    { startSec: 0.5, endSec: 2, text: "Ang ganda ng brush na ito" },
    { startSec: 7, endSec: 9, text: "Ninety nine pesos lang" },
  ],
};

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => {
  h.cleanup();
});

const last = (call: Call): string => call.args.at(-1) ?? "";
const isRender = (call: Call): boolean => last(call).endsWith(".part.mp4");
const isTimingCall = (call: Call): boolean => call.args[1]?.includes("short caption lines") === true;
const callsTo = (bin: string): Call[] => h.calls.filter((c) => c.command === `/bin/${bin}`);
const timingCalls = (): Call[] => callsTo("agy").filter(isTimingCall);
const editorLog = (videoId: string): string[] =>
  eventsAfter(h.db, 0, 500).filter((e) => e.bot === "editor" && e.videoId === videoId && e.kind !== "queued").map((e) => `${e.kind}: ${e.message}`);
const listeningLines = (): number => eventsAfter(h.db, 0, 500).filter((e) => e.bot === "editor" && e.message === "Gemini is listening for the caption timing.").length;

function probeJson(seconds: number, audio = true): string {
  return JSON.stringify({
    streams: [{ codec_type: "video", width: 1080, height: 1920 }, ...(audio ? [{ codec_type: "audio" }] : [])],
    format: { format_name: "mov,mp4", duration: String(seconds) },
  });
}

/** 12.5 s of source with one quiet stretch from 4 to 6 s, which leaves 10.7 s. */
function quietStretch(): void {
  h.ffmpeg = (call) => (call.args.some((a) => a.startsWith("silencedetect=")) ? result({ stderr: "silence_start: 4\nsilence_end: 6\n" }) : null);
  h.probe = (file) => result({ stdout: file.endsWith(".part.mp4") ? probeJson(10.7) : PROBE_MP4 });
}

/** Gemini times the speech with `timing` and describes the video as usual. */
function gemini(timing: () => ReturnType<typeof result>): void {
  h.agy = (call) => (isTimingCall(call) ? timing() : agyOk(UNDERSTOOD));
}

function editor(over: Partial<EditorParams>): void {
  expect(saveBotSettings(h.db, "editor", { ...DEFAULT_EDITOR, ...over }).ok).toBe(true);
}

const captionsOn = (): void => {
  editor({ burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } });
};

async function load(name = "clip.mp4", bytes = "video-bytes-1"): Promise<string> {
  const r = await ingestUpload(
    { db: h.db, dataDir: h.dataDir, loader: DEFAULT_LOADER, run: h.run, findExecutable: h.findExecutable, now: () => h.clock, maxBytes: 1024 * 1024 },
    name,
    Readable.from([Buffer.from(bytes)]),
  );
  if (!r.ok) throw new Error(r.error);
  return r.video.id;
}

const newWorker = (): Worker => new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });

async function drain(): Promise<void> {
  const worker = newWorker();
  for (let i = 0; i < 50 && (await worker.runOnce()); i++) {
    // run every due job
  }
}

async function runBatch(...ids: string[]): Promise<string> {
  const batch = await h.pipeline.startBatch(ids);
  await drain();
  return batch.id;
}

/** Runs the loader jobs, so that the editor job is next. */
async function untilEditor(id: string): Promise<string> {
  const batch = await h.pipeline.startBatch([id]);
  await newWorker().runOnce();
  expect(h.pipeline.mustGetBatch(batch.id).stage).toBe("editor");
  return batch.id;
}

const editsOf = (id: string) => editsForVideo(h.db, id, 20);
const clip = (id: string, attempt: number, part = ""): string => path.join(h.dataDir, "edited", `${id}-${attempt}${part}.mp4`);

describe("the Video Editor's job", () => {
  it("makes one clip, tells what it did, and leaves the original alone", async () => {
    quietStretch();
    const id = await load();
    const original = getVideo(h.db, id)?.storedPath ?? "";
    const sha = (): string => createHash("sha256").update(readFileSync(original)).digest("hex");
    const before = sha();
    const batchId = await runBatch(id);

    expect(h.pipeline.mustGetBatch(batchId)).toMatchObject({ state: "done", cliCallsUsed: 3 });
    expect(sha()).toBe(before);
    expect(readdirSync(path.join(h.dataDir, "edited"))).toEqual([`${id}-1.mp4`]);
    expect(editsOf(id)).toMatchObject([
      {
        batchId,
        attempt: 1,
        state: "passed",
        outputPath: clip(id, 1),
        error: null,
        plan: { mode: "edit", trim: "normal", startAtMs: 0, captions: null, cutCount: 1, cutMs: 1800, reason: null },
        result: { durationMs: 10_700, captionsWanted: false, captionsBurned: false, notes: [] },
      },
    ]);
    expect(editorLog(id)).toEqual(["started: Editing clip.mp4.", "progress: Found 1 quiet part to cut (1.8 s).", "done: Edited: 0:13 to 0:11, 1 cut."]);
    expect(timingCalls()).toEqual([]);
  });

  it("says so when nothing is cut", async () => {
    const id = await load();
    await runBatch(id);
    expect(editorLog(id)).toEqual(["started: Editing clip.mp4.", "done: Edited: 0:13, no cuts."]);
  });

  it("logs each note as a warning before the last line", async () => {
    h.ffmpeg = (call) => (call.args.some((a) => a.startsWith("silencedetect=")) ? result({ stderr: "silence_start: 1\nsilence_end: 12\n" }) : null);
    const id = await load();
    await runBatch(id);
    expect(editorLog(id)).toEqual(["started: Editing clip.mp4.", "warning: Most of this clip is quiet, so nothing was cut.", "done: Edited: 0:13, no cuts."]);
  });

  it("only records the original when editing is off", async () => {
    editor({ enabled: false, watermarkPath: path.join(h.dataDir, "gone.png"), burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } });
    const id = await load();
    await runBatch(id);
    expect(existsSync(path.join(h.dataDir, "edited"))).toBe(false);
    expect(timingCalls()).toEqual([]);
    expect(editsOf(id)).toMatchObject([{ attempt: 1, state: "passed", outputPath: null, plan: { mode: "original", keeps: [], sourceDurationMs: 12_500 } }]);
    expect(editorLog(id)).toEqual(["done: Editing is off, so the clip goes on unchanged."]);
  });

  it("does not count a skipped start as a quiet part", () => {
    const plan: EditPlan = {
      version: 1, mode: "edit", width: 1080, height: 1920, fps: 30, trim: "normal", startAtMs: 1000, captions: null,
      keeps: [{ from: 30, to: 90 }, { from: 150, to: 300 }], sourceDurationMs: 10_000, cutCount: 2, cutMs: 3000, reason: null,
    };
    expect(quietCuts(plan)).toEqual({ count: 1, ms: 2000 });
    expect(quietCuts({ ...plan, startAtMs: 0, keeps: [{ from: 60, to: 300 }], cutCount: 1, cutMs: 2000 })).toEqual({ count: 1, ms: 2000 });
  });
});

describe("a render that goes wrong", () => {
  it("cleans up after a restart in the middle of a render and makes a new attempt", async () => {
    const id = await load();
    const batchId = await untilEditor(id);
    const started = createEdit(
      h.db,
      {
        videoId: id, batchId, state: "rendering",
        plan: { version: 1, mode: "edit", width: 1080, height: 1920, fps: 30, trim: "normal", startAtMs: 0, captions: null, keeps: [{ from: 0, to: 375 }], sourceDurationMs: 12_500, cutCount: 0, cutMs: 0, reason: null },
      },
      h.clock,
    );
    mkdirSync(path.join(h.dataDir, "edited"));
    writeFileSync(clip(id, 1, ".part"), "half");
    await drain();
    expect(readdirSync(path.join(h.dataDir, "edited"))).toEqual([`${id}-2.mp4`]);
    expect(editsOf(id)).toMatchObject([
      { attempt: 2, state: "passed", outputPath: clip(id, 2) },
      { id: started.id, attempt: 1, state: "failed", outputPath: null, error: "The app was closed while this clip was being made." },
    ]);
  });

  it("picks the job up again after the app is closed during the render", async () => {
    const id = await load();
    const batchId = await untilEditor(id);
    const closing = newWorker();
    h.ffmpeg = (call) => {
      if (!isRender(call)) return null;
      writeFileSync(last(call), "half");
      void closing.stop();
      return result({ exitCode: null, aborted: true });
    };
    expect(await closing.runOnce()).toBe(false);
    expect(getVideo(h.db, id)?.status).toBe("processing");
    expect(editsOf(id)).toMatchObject([{ attempt: 1, state: "rendering" }]);

    h.ffmpeg = () => null;
    expect(requeueInterruptedJobs(h.db, h.clock)).toBe(1);
    await drain();
    expect(jobsForBatch(h.db, batchId).filter((j) => j.bot === "editor")).toMatchObject([{ state: "done" }]);
    expect(editsOf(id).map((e) => [e.attempt, e.state])).toEqual([[2, "passed"], [1, "failed"]]);
  });

  it("keeps the clip when a finished job runs once more", async () => {
    const id = await load();
    const batchId = await untilEditor(id);
    const job = jobsForBatch(h.db, batchId).find((j) => j.bot === "editor");
    if (job === undefined) throw new Error("There is no editor job.");
    // The clip is made, but the app closes before the job is marked done.
    await h.pipeline.runJob(job, new AbortController().signal);
    await drain();
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("done");
    expect(editsOf(id)).toHaveLength(1);
    expect(h.calls.filter(isRender)).toHaveLength(2); // the render and the check of its file
  });

  it("fails only the video FFmpeg could not edit", async () => {
    const bad = await load("bad.mp4", "bytes-1");
    const good = await load("good.mp4", "bytes-2");
    h.ffmpeg = (call) => {
      if (!isRender(call) || !last(call).includes(bad)) return null;
      writeFileSync(last(call), "half");
      return result({ exitCode: 1, stderr: "Conversion failed!" });
    };
    const batchId = await runBatch(bad, good);

    expect(h.pipeline.mustGetBatch(batchId).state).toBe("done");
    expect([getVideo(h.db, bad)?.status, getVideo(h.db, good)?.status]).toEqual(["failed", "ready"]);
    const message = "FFmpeg could not make the edited clip: Conversion failed!";
    expect(editsOf(bad)).toMatchObject([{ state: "failed", outputPath: null, error: message }]);
    expect(editorLog(bad).at(-1)).toBe(`failed: ${message}`);
    expect(readdirSync(path.join(h.dataDir, "edited"))).toEqual([`${good}-1.mp4`]);
  });

  it("writes a failed edit when it stops before there is a plan", async () => {
    const id = await load();
    const batchId = await untilEditor(id);
    h.probe = () => result({ exitCode: 1 });
    await drain();
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("failed");
    expect(editsOf(id)).toMatchObject([{ attempt: 1, state: "failed", outputPath: null, plan: { mode: "edit", keeps: [] } }]);
    expect(editsOf(id)[0]?.error).toContain("ffprobe could not read this file");
  });
});

describe("burned captions", () => {
  it("asks Gemini once for the timing, and the SEO Caption bot still listens for itself", async () => {
    quietStretch();
    captionsOn();
    gemini(() => agyOk(SPEECH));
    const id = await load();
    const batchId = await runBatch(id);

    expect(timingCalls()).toHaveLength(1);
    // The call can take minutes, so the log says what the editor is waiting for.
    expect(listeningLines()).toBe(1);
    const call = timingCalls()[0];
    expect(call?.cwd).toBe(path.join(h.dataDir, "audio"));
    expect(call?.args[1]).toContain(`Listen to the audio file @${id}.wav.`);
    expect(h.db.prepare("SELECT bot, engine, video_id FROM cli_calls ORDER BY id").all()).toEqual([
      { bot: "editor", engine: "antigravity-cli", video_id: id },
      { bot: "rvs", engine: "claude-cli", video_id: id },
      { bot: "seo", engine: "antigravity-cli", video_id: id },
      { bot: "seo", engine: "claude-cli", video_id: id },
    ]);
    expect(h.pipeline.mustGetBatch(batchId).cliCallsUsed).toBe(4);
    expect(getTranscript(h.db, id)?.text).toBe(UNDERSTOOD.transcript);
    expect(storedSpeechLines(h.db, id)).toEqual(SPEECH.lines);

    expect(editsOf(id)).toMatchObject([{ plan: { captions: "clean" }, result: { captionsWanted: true, captionsBurned: true, notes: [] } }]);
    const ass = readFileSync(path.join(h.dataDir, "work", id, "edit-1", "captions.ass"), "utf8");
    // The second line moves forward by the 1.8 s that were cut before it.
    const shown = (times: string): string => ass.split("\n").filter((l) => l.startsWith(`Dialogue: 1,${times},`)).map((l) => l.replace(/^.*\}/, "")).join(" ");
    expect(shown("0:00:00.50,0:00:02.00")).toBe("Ang ganda ng brush na ito");
    expect(shown("0:00:05.20,0:00:07.20")).toBe("Ninety nine pesos lang");
  });

  it("uses the stored lines again in a later batch", async () => {
    captionsOn();
    gemini(() => agyOk(SPEECH));
    const id = await load();
    await runBatch(id);
    h.report = readyReport(false);
    await runBatch(id);
    expect(timingCalls()).toHaveLength(1);
    expect(listeningLines()).toBe(1);
    expect(editsOf(id).map((e) => e.result?.captionsBurned)).toEqual([true, true]);
  });

  it("pulls the sound out itself when the Loader made no WAV", async () => {
    captionsOn();
    expect(saveBotSettings(h.db, "loader", { ...DEFAULT_LOADER, autoExtractAudio: false }).ok).toBe(true);
    gemini(() => agyOk(SPEECH));
    const id = await load();
    await runBatch(id);
    const folder = path.join(h.dataDir, "work", id, "edit-1");
    expect(timingCalls().map((c) => c.cwd)).toEqual([folder]);
    expect(timingCalls()[0]?.args[1]).toContain("@speech.wav.");
    expect(existsSync(path.join(folder, "speech.wav"))).toBe(true);
  });

  it("asks nothing for a video without sound", async () => {
    captionsOn();
    h.probe = () => result({ stdout: probeJson(12.5, false) });
    const id = await load();
    await runBatch(id);
    expect(timingCalls()).toEqual([]);
    expect(editsOf(id)).toMatchObject([{ state: "passed", result: { hasAudio: false, captionsWanted: false, notes: [] } }]);
  });

  const outcome = (id: string) => {
    const made = editsOf(id)[0];
    return { clip: made?.outputPath === clip(id, 1), wanted: made?.result?.captionsWanted, burned: made?.result?.captionsBurned, notes: made?.result?.notes };
  };

  it("goes on without captions when Gemini isn't ready", async () => {
    captionsOn();
    h.report = readyReport(false);
    const id = await load();
    await runBatch(id);
    const note = "Captions were left out: Gemini isn't ready.";
    expect(callsTo("agy")).toEqual([]);
    expect(outcome(id)).toEqual({ clip: true, wanted: true, burned: false, notes: [note] });
    expect(editorLog(id)).toEqual(["started: Editing clip.mp4.", `warning: ${note}`, "done: Edited: 0:13, no cuts."]);
  });

  it("stops asking Gemini for the whole batch when it can't start", async () => {
    captionsOn();
    // Paid credits were switched on after the last check.
    h.agySettings = JSON.stringify({ useG1Credits: true });
    const id = await load();
    await runBatch(id);
    expect(callsTo("agy")).toEqual([]);
    expect(outcome(id)).toEqual({ clip: true, wanted: true, burned: false, notes: ["Captions were left out: Gemini isn't ready."] });
    expect(editorLog(id).some((l) => l.startsWith("warning: Gemini couldn't start:"))).toBe(true);
  });

  it.each([
    ["keeps failing", () => result({ timedOut: true, exitCode: null }), DEFAULT_MANAGER.maxRetriesPerBot + 1],
    ["could not hear the file", () => agyOk({ heard: false, lines: [] }), 1],
  ])("goes on without captions when Gemini %s", async (_what, timing, calls) => {
    captionsOn();
    gemini(timing);
    const id = await load();
    await runBatch(id);
    expect(timingCalls()).toHaveLength(calls);
    expect(outcome(id)).toEqual({ clip: true, wanted: true, burned: false, notes: ["Captions were left out: Gemini couldn't time the speech."] });
    // Nothing is stored, so a later batch may ask again.
    expect(storedSpeechLines(h.db, id)).toBeNull();
  });

  it("does not expect captions when nobody speaks, and remembers that", async () => {
    captionsOn();
    gemini(() => agyOk({ heard: true, lines: [] }));
    const id = await load();
    await runBatch(id);
    expect(outcome(id)).toEqual({ clip: true, wanted: false, burned: false, notes: ["Captions were left out: nobody speaks in this clip."] });
    await runBatch(id);
    expect(timingCalls()).toHaveLength(1);
  });

  it("spends no AI call when this FFmpeg can't draw text", async () => {
    captionsOn();
    gemini(() => agyOk(SPEECH));
    h.ffmpeg = (call) => (last(call) === "-filters" ? result({ stdout: " .. zscale  V->V  A filter." }) : null);
    const id = await load();
    await runBatch(id);
    expect(timingCalls()).toEqual([]);
    expect(outcome(id)).toEqual({ clip: true, wanted: true, burned: false, notes: ["Captions were left out: this FFmpeg can't draw text."] });
  });

  it("waits for the quota during the timing call, then goes on", async () => {
    captionsOn();
    gemini(() => result({ exitCode: 1, stderr: "Resource exhausted: quota" }));
    const id = await load();
    const batchId = await runBatch(id);
    expect(jobsForBatch(h.db, batchId).find((j) => j.bot === "editor")).toMatchObject({ state: "parked", attempts: 0 });
    expect(h.pipeline.mustGetBatch(batchId)).toMatchObject({ state: "running", stage: "editor" });
    expect(editsOf(id)).toEqual([]);

    gemini(() => agyOk(SPEECH));
    h.clock = new Date(h.clock.getTime() + 61 * 60_000);
    await drain();
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("done");
    expect(editsOf(id)).toMatchObject([{ attempt: 1, state: "passed", result: { captionsBurned: true } }]);
  });

  it("stops the batch when the AI call budget is used up", async () => {
    captionsOn();
    expect(saveBotSettings(h.db, "manager", { ...DEFAULT_MANAGER, maxCliCallsPerBatch: 1 }).ok).toBe(true);
    gemini(() => result({ timedOut: true, exitCode: null }));
    const id = await load();
    const batchId = await runBatch(id);
    expect(h.pipeline.mustGetBatch(batchId)).toMatchObject({ state: "failed", stage: "editor", cliCallsUsed: 1 });
    expect(editsOf(id)).toMatchObject([{ state: "failed", outputPath: null }]);
  });

  it("accepts only the answer that was asked for", () => {
    expect(SpeechAnswerSchema.safeParse(SPEECH).success).toBe(true);
    const line = SPEECH.lines[0];
    expect(SpeechAnswerSchema.safeParse({ ...SPEECH, note: "x" }).success).toBe(false);
    expect(SpeechAnswerSchema.safeParse({ heard: true, lines: [{ ...line, speaker: "A" }] }).success).toBe(false);
    expect(SpeechAnswerSchema.safeParse({ heard: true, lines: Array.from({ length: 401 }, () => line) }).success).toBe(false);
  });
});

describe("the watermark", () => {
  const batches = (): unknown => h.db.prepare("SELECT count(*) AS n FROM batches").get()?.["n"];
  const onlyLocal = "The watermark must be a file on this computer. Fix it in Video Editor settings.";

  it("stops a batch from starting when the image can't be used", async () => {
    const id = await load();
    const missing = path.join(h.dataDir, "logo.png");
    for (const [watermarkPath, message] of [
      [missing, `The watermark image was not found: ${missing}. Fix it in Video Editor settings.`],
      ["https://example.com/logo.png", onlyLocal],
      ["\\\\server\\share\\logo.png", onlyLocal],
      ["logo.png", onlyLocal],
    ] as const) {
      editor({ watermarkPath });
      await expect(h.pipeline.startBatch([id])).rejects.toMatchObject({ status: 409, message });
    }
    expect(batches()).toBe(0);
    expect(getVideo(h.db, id)?.status).toBe("queued");
  });

  it("starts one batch when Run is pressed twice at once", async () => {
    const logo = path.join(h.dataDir, "logo.png");
    writeFileSync(logo, "png");
    editor({ watermarkPath: logo });
    const id = await load();
    const both = await Promise.allSettled([h.pipeline.startBatch([id]), h.pipeline.startBatch([id])]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(batches()).toBe(1);
  });

  it("is drawn, and fails the video before any AI call when it vanished", async () => {
    const logo = path.join(h.dataDir, "logo.png");
    writeFileSync(logo, "png");
    editor({ watermarkPath: logo, burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } });
    gemini(() => agyOk(SPEECH));
    const kept = await load("kept.mp4", "bytes-1");
    await runBatch(kept);
    expect(h.calls.find((c) => c.command === "/bin/ffmpeg" && isRender(c))?.args).toContain(logo);

    const id = await load("later.mp4", "bytes-2");
    const batchId = await untilEditor(id);
    rmSync(logo);
    await drain();
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("failed");
    expect(editsOf(id)[0]).toMatchObject({ state: "failed", error: `The watermark image was not found: ${logo}. Fix it in Video Editor settings.` });
    expect(timingCalls()).toHaveLength(1);
  });
});
