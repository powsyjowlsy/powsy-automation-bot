import { existsSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { DEFAULT_EDITOR, DEFAULT_LOADER, DEFAULT_RVS, DEFAULT_SEO, type Hold } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventsAfter } from "../src/db/botLog.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { createEngineMonitor } from "../src/engines/detect.js";
import { claimCliCall, giveBackCliCall } from "../src/engines/engineCalls.js";
import { editsForVideo } from "../src/media/edits.js";
import { ingestUpload } from "../src/media/upload.js";
import { captionsFor as storedCaptions, getTranscript, getVideo } from "../src/media/videos.js";
import { afterEngineCheck } from "../src/pipeline/geminiUse.js";
import { clearHold, loadHold, setHold } from "../src/pipeline/hold.js";
import { jobsForBatch, type Job } from "../src/pipeline/queue.js";
import { storedSpeechLines } from "../src/pipeline/speechLines.js";
import { Worker } from "../src/pipeline/worker.js";
import type { RunResult } from "../src/proc/run.js";
import { saveBotSettings } from "../src/settings/botSettings.js";
import { HOME, REVIEW_PASS, UNDERSTOOD, agyOk, captionsFor, claudeOk, claudeUsage, claudeUsageFor, createHarness, extraUsage, isReview, promptOf, readyReport, result, reviewOk, type Call, type Harness } from "./harness.js";

/*
 * The stand-ins answer from `signedIn`, both when they are asked for their status and when
 * they are given work, and the engine checks are the real ones. So signing out, signing in
 * again and going on without Gemini run as they would with the real tools.
 */

const CLAUDE_LOST = result({ exitCode: 1, stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }) });
/** What a tool may print about an account. None of it may be kept. */
const PRIVATE = ["someone@example.com", "accounts.example.com", "WXYZ-1234", "Made Up Organisation"];
const DETAILS = "https://accounts.example.com/device?code=WXYZ-1234 (code WXYZ-1234, someone@example.com, Made Up Organisation)";
/** The words Antigravity CLI has for it. */
const GEMINI_LOST = result({ exitCode: 1, stderr: `Authentication required. Please visit the URL to log in: ${DETAILS}` });
/** Words that the app does not know. */
const NEW_WORDS = `Session ended for ${DETAILS}`;
const SPEECH = { heard: true, lines: [{ startSec: 1, endSec: 2, text: "Hello" }] };
const PAUSED = "Work is paused because";

let h: Harness;
let signedIn: { claude: boolean; gemini: boolean };
/** The account is signed out just before the first call this is true for. */
let loseAt: (call: Call) => boolean;
/** What a tool prints when it is given work and nobody is signed in. */
let lostWords: { claude: RunResult; gemini: RunResult };
/** What Claude prints about the plan. */
let planReport: () => RunResult;
let monitor: ReturnType<typeof createEngineMonitor>;
let worker: Worker;

const isStatus = (call: Call): boolean => call.args[0] === "auth" || call.args[0] === "login";
const isPlanQuestion = (call: Call): boolean => call.args[1] === "/usage";
const isTestPrompt = (call: Call): boolean => promptOf(call).startsWith("Reply with only the word OK");
const isTiming = (call: Call): boolean => promptOf(call).includes("short caption lines");
const isListening = (call: Call): boolean => promptOf(call).startsWith("Watch and listen");
const isFrames = (call: Call): boolean => promptOf(call).startsWith("Use the Read tool");
const isWriting = (call: Call): boolean => promptOf(call).startsWith("Write social media captions");
const isWork = (call: Call): boolean => (call.command === "/bin/claude" || call.command === "/bin/agy") && !isStatus(call) && !isPlanQuestion(call) && !isTestPrompt(call);
const workCalls = (): Call[] => h.calls.filter(isWork);
const claudeWork = (): Call[] => workCalls().filter((call) => call.command === "/bin/claude");

function answer(call: Call): RunResult {
  const claude = call.command === "/bin/claude";
  const account = claude ? "claude" : "gemini";
  if (isStatus(call)) {
    if (!claude) return result({ exitCode: signedIn.gemini ? 0 : 1 });
    return result({ exitCode: signedIn.claude ? 0 : 1, stdout: JSON.stringify({ authMethod: signedIn.claude ? "claude.ai" : "none" }) });
  }
  if (isPlanQuestion(call)) return planReport();
  if (isWork(call) && loseAt(call)) {
    signedIn[account] = false;
    loseAt = () => false;
  }
  if (!signedIn[account]) return lostWords[account];
  if (isTestPrompt(call)) return result({ stdout: JSON.stringify({ status: "SUCCESS", response: "OK" }) });
  if (isReview(call)) return reviewOk(call, REVIEW_PASS);
  if (isTiming(call)) return agyOk(SPEECH);
  if (isListening(call)) return agyOk(UNDERSTOOD);
  if (isFrames(call)) return claudeOk({ transcript: "", language: "none", onScreen: "A bamboo toothbrush." });
  return reviewOk(call, captionsFor(["tiktok"]));
}

const newWorker = (): Worker => new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });

function newMonitor(): ReturnType<typeof createEngineMonitor> {
  const made: ReturnType<typeof createEngineMonitor> = createEngineMonitor(
    { env: {}, platform: process.platform, homeDir: HOME, findExecutable: h.findExecutable, claudeStart: h.claudeStart, run: h.run, readTextFile: h.readTextFile, extraUsage: () => usage.extra(), now: () => h.clock },
    (report, accounts, changed) => {
      h.report = report;
      afterEngineCheck(h.db, report, accounts, changed, h.clock);
    },
  );
  const usage = claudeUsageFor(h, made);
  h.claudeUsage = usage;
  return made;
}

beforeEach(() => {
  h = createHarness(MIGRATIONS, "disk");
  signedIn = { claude: true, gemini: true };
  lostWords = { claude: CLAUDE_LOST, gemini: GEMINI_LOST };
  loseAt = () => false;
  planReport = () => result({ stdout: claudeUsage({ extra: extraUsage(false) }) });
  h.claude = answer;
  h.agy = answer;
  h.review = answer;
  // The harness writes a file for every FFmpeg run, and "-version" is not one.
  h.ffmpeg = (call) => (call.args.at(-1) === "-version" ? result({ stdout: "ffmpeg version 7.0" }) : null);
  monitor = newMonitor();
  h.check = () => monitor.run({ deep: false });
  h.latest = () => monitor.latest() ?? h.report;
  h.accounts = () => monitor.accounts();
  worker = newWorker();
});

afterEach(async () => {
  await worker.stop();
  h.cleanup();
});

/** True for the `n`th call of a kind. The call itself is already in the list. */
const nth = (n: number, kind: (call: Call) => boolean) => (call: Call): boolean => kind(call) && h.calls.filter(kind).length === n;

async function load(name: string): Promise<string> {
  const r = await ingestUpload(
    { db: h.db, dataDir: h.dataDir, loader: DEFAULT_LOADER, run: h.run, findExecutable: h.findExecutable, now: () => h.clock, maxBytes: 1024 * 1024 },
    `${name}.mp4`,
    Readable.from([Buffer.from(`bytes of ${name}`)]),
  );
  if (!r.ok) throw new Error(r.error);
  return r.video.id;
}

const loadThree = async (): Promise<string[]> => [await load("one"), await load("two"), await load("three")];

async function drain(): Promise<void> {
  for (let i = 0; i < 80 && (await worker.runOnce()); i++) {
    // run every due job
  }
}

/** Closes the app and opens it again. The worker starts as it does with the app; a test wakes it itself. */
async function restart(): Promise<void> {
  await worker.stop();
  h.restart();
  monitor = newMonitor();
  await monitor.run({ deep: false });
  worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock, pollMs: 3_600_000 });
  worker.start();
  await worker.whenIdle();
}

/** Wakes the started worker and waits until the batch is done. */
async function finish(batchId: string): Promise<void> {
  worker.kick();
  await expect.poll(() => h.pipeline.mustGetBatch(batchId).state, { timeout: 10_000 }).toBe("done");
}

const used = (batchId: string): number => h.pipeline.mustGetBatch(batchId).cliCallsUsed;
const recorded = (): number => h.db.prepare("SELECT id FROM cli_calls").all().length;
const openJobs = (batchId: string): Job[] => jobsForBatch(h.db, batchId).filter((j) => j.state !== "done");
const messages = (start: string): string[] => eventsAfter(h.db, 0, 500).filter((e) => e.message.startsWith(start)).map((e) => e.message);
const statuses = (ids: readonly string[]): unknown[] => ids.map((id) => getVideo(h.db, id)?.status);
const hold = (): Hold | null => loadHold(h.db, h.clock);
const store = (text: string): void => {
  // The table itself refuses text that isn't JSON, so a damaged file has to be faked.
  h.db.exec("PRAGMA ignore_check_constraints = ON");
  h.db.prepare("INSERT INTO app_settings (key, value_json, updated_at) VALUES ('hold', ?, ?)").run(text, h.clock.toISOString());
};

describe("a batch that loses the Claude sign-in", () => {
  it.each([
    ["the captions", "seo", isWriting, 1],
    ["the review", "rvs", isReview, 1],
  ] as const)("waits at %s of video 2, also after a restart, and finishes all 3 after Resume", async (_what, bot, kind, done) => {
    const ids = await loadThree();
    const batch = await h.pipeline.startBatch(ids);
    loseAt = nth(2, kind);
    await drain();

    const at = h.clock.toISOString();
    expect(hold()).toEqual({ reason: "sign-in-lost", engine: "claude-cli", at });
    expect(statuses(ids)).not.toContain("failed");
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "running", stage: bot });
    // Both waiting videos are as if they had never been tried.
    expect(openJobs(batch.id).map((j) => [j.bot, j.videoId, j.state, j.attempts])).toEqual([[bot, ids[1], "queued", 0], [bot, ids[2], "queued", 0]]);
    // The call that found nobody signed in is on record, and costs the batch nothing.
    const usedBefore = used(batch.id);
    expect(recorded()).toBe(usedBefore + 1);
    expect(workCalls()).toHaveLength(usedBefore + 1);
    if (bot === "rvs") expect(ids.map((id) => editsForVideo(h.db, id, 20).map((e) => e.review?.outcome ?? null))).toEqual([["passed"], [null], [null]]);
    if (bot === "seo") expect(ids.filter((id) => storedCaptions(h.db, id).length > 0)).toHaveLength(done);

    h.clock = new Date(h.clock.getTime() + 60_000);
    await restart();
    expect(hold()).toEqual({ reason: "sign-in-lost", engine: "claude-cli", at });
    expect(workCalls()).toHaveLength(usedBefore + 1);
    expect(openJobs(batch.id).map((j) => [j.state, j.attempts])).toEqual([["queued", 0], ["queued", 0]]);

    // Resume does nothing until the user has signed in again.
    await expect(h.pipeline.releaseHold()).rejects.toMatchObject({ status: 409, message: "Claude isn't ready, so work stays paused. Claude Code is not signed in." });
    await drain();
    expect(hold()).not.toBeNull();
    expect(workCalls()).toHaveLength(usedBefore + 1);

    signedIn.claude = true;
    // Being signed in is not enough either: only Resume starts the work.
    await monitor.run({ deep: false });
    await drain();
    expect(workCalls()).toHaveLength(usedBefore + 1);

    await h.pipeline.releaseHold();
    expect(hold()).toBeNull();
    await finish(batch.id);
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done", stage: "finished", cliCallsUsed: 9, audit: { ok: true } });
    expect(statuses(ids)).toEqual(["ready", "ready", "ready"]);
    expect(ids.map((id) => editsForVideo(h.db, id, 20).map((e) => e.review?.outcome))).toEqual([["passed"], ["passed"], ["passed"]]);
    expect(recorded()).toBe(10);
    expect(messages(PAUSED)).toEqual(["Work is paused because Claude was signed out. Your videos are safe. Sign in again, then press Resume."]);
    expect(messages("Work goes on.")).toHaveLength(1);
  });

  it("waits when still frames are what Claude was asked about", async () => {
    signedIn.gemini = false;
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    loseAt = isFrames;
    await drain();
    expect(hold()?.engine).toBe("claude-cli");
    expect(getTranscript(h.db, id)).toBeNull();
    expect(used(batch.id)).toBe(1);
    signedIn.claude = true;
    await h.pipeline.releaseHold();
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done", cliCallsUsed: 3 });
  });

  it("keeps a wait for quota at its own time", async () => {
    const reset = new Date(h.clock.getTime() + 60 * 60_000);
    const ids = [await load("one"), await load("two")];
    const batch = await h.pipeline.startBatch(ids);
    // Video 1 runs into the limit, then video 2 finds Claude signed out.
    h.claude = (call) =>
      nth(1, isWriting)(call)
        ? result({ exitCode: 1, stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: `Claude AI usage limit reached|${reset.getTime() / 1000}` }) })
        : answer(call);
    loseAt = nth(2, isWriting);
    await drain();
    const parked = { videoId: ids[0], state: "parked", runAfter: reset.toISOString(), attempts: 0 };
    expect(openJobs(batch.id)).toMatchObject([parked, { videoId: ids[1], state: "queued", attempts: 0 }]);
    // Waiting for a limit is no reason to tell the user about another account.
    const waits = messages("The usage limit of your Claude plan");
    expect(waits.length).toBeGreaterThan(0);
    expect(waits.join(" ")).not.toMatch(/account|sign/i);

    await restart();
    expect(openJobs(batch.id)[0]).toMatchObject(parked);
    signedIn.claude = true;
    await h.pipeline.releaseHold();
    await drain();
    expect(openJobs(batch.id)).toMatchObject([parked]);
    expect(statuses(ids)).toEqual(["processing", "ready"]);

    h.clock = new Date(reset.getTime() + 1000);
    await finish(batch.id);
    expect(statuses(ids)).toEqual(["ready", "ready"]);
  });

  it("is paused at the next start when the app closes at that moment", async () => {
    const batch = await h.pipeline.startBatch([await load("one")]);
    const closing = newWorker();
    loseAt = (call) => {
      if (!isReview(call)) return false;
      void closing.stop();
      return true;
    };
    for (let i = 0; i < 10 && (await closing.runOnce()); i++) {
      // run until the review
    }
    expect(hold()?.engine).toBe("claude-cli");
    expect(openJobs(batch.id)).toMatchObject([{ bot: "rvs", state: "queued", attempts: 0 }]);
    expect(used(batch.id)).toBe(0);
  });
});

describe("a batch that loses the Gemini sign-in", () => {
  /** Where Gemini works, and which settings give it that work. */
  const places = [
    ["listening", isListening, () => undefined],
    ["the caption timing", isTiming, () => saveBotSettings(h.db, "editor", { ...DEFAULT_EDITOR, burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } })],
    ["the review", isReview, () => saveBotSettings(h.db, "rvs", { ...DEFAULT_RVS, assignedEngine: "antigravity-cli" })],
    ["writing captions", isWriting, () => saveBotSettings(h.db, "seo", { ...DEFAULT_SEO, assignedEngine: "antigravity-cli" })],
  ] as const;

  describe.each(places)("during %s", (what, kind, choose) => {
    let ids: string[];
    let batchId: string;
    let callsBefore: number;

    beforeEach(async () => {
      choose();
      ids = await loadThree();
      batchId = (await h.pipeline.startBatch(ids)).id;
      loseAt = nth(2, kind);
      await drain();
      callsBefore = workCalls().length;

      expect(hold()).toEqual({ reason: "sign-in-lost", engine: "antigravity-cli", at: h.clock.toISOString() });
      expect(messages(PAUSED)).toEqual(["Work is paused because Gemini was signed out. Your videos are safe. Sign in again, then press Resume."]);
      expect(messages("Gemini couldn't start")).toEqual([]);
      expect(statuses(ids)).not.toContain("failed");
      expect(openJobs(batchId).map((j) => [j.videoId, j.state, j.attempts])).toEqual([[ids[1], "queued", 0], [ids[2], "queued", 0]]);
      expect(callsBefore).toBe(used(batchId) + 1);

      // Nothing second-best was saved for video 2.
      const second = ids[1] ?? "";
      if (kind === isListening) {
        expect(getTranscript(h.db, second)).toBeNull();
        expect(existsSync(path.join(h.dataDir, "work", second, "frames"))).toBe(false);
      }
      if (kind === isTiming) expect(editsForVideo(h.db, second, 20)).toEqual([]);
      if (kind === isReview) expect(editsForVideo(h.db, second, 20)).toMatchObject([{ state: "reviewing", review: null }]);
      if (kind === isWriting) expect(storedCaptions(h.db, second)).toEqual([]);
    });

    const allDone = (): void => {
      const batch = h.pipeline.mustGetBatch(batchId);
      expect(batch).toMatchObject({ state: "done", stage: "finished" });
      expect(batch.audit?.ok).toBe(true);
      expect(statuses(ids)).toEqual(["ready", "ready", "ready"]);
      expect(ids.map((id) => editsForVideo(h.db, id, 20).map((e) => e.review?.outcome))).toEqual([["passed"], ["passed"], ["passed"]]);
      expect(hold()).toBeNull();
      // Every call that did something was counted, and only the lost one was not.
      expect(recorded()).toBe(batch.cliCallsUsed + 1);
    };

    it("goes on with Gemini after signing in again", async () => {
      signedIn.gemini = true;
      await h.pipeline.releaseHold();
      await drain();
      allDone();
      expect(workCalls().slice(callsBefore).filter(kind).map((c) => c.command)).toEqual(["/bin/agy", "/bin/agy"]);
      expect(ids.map((id) => getTranscript(h.db, id)?.source)).toEqual(["antigravity-cli", "antigravity-cli", "antigravity-cli"]);
    });

    it("finishes with Claude when the user goes on without Gemini", async () => {
      await h.pipeline.releaseHold();
      await drain();
      allDone();
      expect(workCalls().slice(callsBefore).filter((c) => c.command === "/bin/agy")).toEqual([]);
      expect(messages(PAUSED)).toHaveLength(1);
      if (what === "the caption timing") expect(ids.map((id) => storedSpeechLines(h.db, id) !== null)).toEqual([true, false, false]);
    });
  });

  it("goes on without Gemini although a test prompt worked before", async () => {
    await monitor.run({ deep: true });
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    loseAt = isListening;
    await drain();
    expect(hold()?.engine).toBe("antigravity-cli");
    await h.pipeline.releaseHold();
    await drain();
    expect(hold()).toBeNull();
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
    expect(getTranscript(h.db, id)?.source).toBe("claude-frames");
  });

  it("keeps the review and the first clip when a re-edit finds Gemini signed out", async () => {
    saveBotSettings(h.db, "editor", { ...DEFAULT_EDITOR, burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } });
    // 12.5 s with one quiet stretch. A clip without that stretch is 10.7 s long.
    let cut = false;
    h.probe = (file) =>
      result({ stdout: JSON.stringify({ streams: [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }], format: { format_name: "mov,mp4", duration: cut && file.endsWith(".part.mp4") ? "10.7" : "12.5" } }) });
    const { ffmpeg } = h;
    h.ffmpeg = (call) => {
      if (call.args.some((a) => a.startsWith("silencedetect="))) return result({ stderr: "silence_start: 4\nsilence_end: 6\n" });
      if (call.args.at(-1)?.endsWith(".part.mp4") === true) cut = call.args.join(" ").includes("between(n,");
      return ffmpeg(call);
    };
    const reviewsDone = (): number => h.calls.filter(isReview).length;
    h.review = (call) => {
      if (reviewsDone() > 1) return answer(call);
      // The stored lines are gone, so the re-edit has to ask again.
      h.db.exec("DELETE FROM video_speech_lines");
      return reviewOk(call, { verdict: "revise", problems: [{ code: "choppy-cuts", message: "The cuts feel rushed." }], change: { trim: "off", startAtSec: 0, captions: "keep" } });
    };
    loseAt = nth(2, isTiming);
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    const story = () => editsForVideo(h.db, id, 20).reverse().map((e) => [e.attempt, e.review?.outcome ?? null]);
    expect(hold()?.engine).toBe("antigravity-cli");
    expect(story()).toEqual([[1, "revise"]]);
    expect(messages("The re-edit failed")).toEqual([]);

    signedIn.gemini = true;
    await h.pipeline.releaseHold();
    await drain();
    expect(story()).toEqual([[1, "revise"], [2, "passed"]]);
    expect(reviewsDone()).toBe(2);
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
  });

  it("does not pause for a paid credits switch: Claude takes over as before", async () => {
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    h.agySettings = JSON.stringify({ useG1Credits: true });
    await drain();
    expect(hold()).toBeNull();
    expect(workCalls().some((c) => c.command === "/bin/agy")).toBe(false);
    expect(messages("Gemini couldn't start")).toHaveLength(1);
    expect(getTranscript(h.db, id)?.source).toBe("claude-frames");
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done", cliCallsUsed: 3 });
  });
});

describe("a Gemini sign-in that a check finds lost", () => {
  const look = async (): Promise<void> => {
    await monitor.run({ deep: false });
  };
  const sources = (ids: readonly string[]): unknown[] => ids.map((id) => getTranscript(h.db, id)?.source ?? null);
  const inUse = (): unknown => h.db.prepare("SELECT value_json FROM app_settings WHERE key = 'counts-on-gemini'").get()?.["value_json"];

  /** Runs a batch of three until the captions of video 1 are written. Gemini has heard only that one. */
  async function firstOfThree(): Promise<{ ids: string[]; batchId: string }> {
    const ids = await loadThree();
    const { id } = await h.pipeline.startBatch(ids);
    while (h.calls.filter(isWriting).length === 0 && (await worker.runOnce())) {
      // up to the captions
    }
    expect(sources(ids)).toEqual(["antigravity-cli", null, null]);
    return { ids, batchId: id };
  }

  it.each([
    ["AI Engines is opened", look],
    ["the app is closed and opened again", restart],
  ])("pauses the batch when %s, and goes on with Gemini after Resume", async (_what, check) => {
    const { ids, batchId } = await firstOfThree();
    const before = workCalls().length;
    const usedBefore = used(batchId);
    signedIn.gemini = false;
    await check();
    expect(hold()).toEqual({ reason: "sign-in-lost", engine: "antigravity-cli", at: h.clock.toISOString() });
    await drain();
    await look();
    // Nothing second-best was made, nothing was paid for, and it is said once.
    expect(sources(ids)).toEqual(["antigravity-cli", null, null]);
    expect(workCalls()).toHaveLength(before);
    expect(used(batchId)).toBe(usedBefore);
    expect(openJobs(batchId).map((j) => [j.videoId, j.state, j.attempts])).toEqual([[ids[1], "queued", 0], [ids[2], "queued", 0]]);
    expect(messages(PAUSED)).toEqual(["Work is paused because Gemini was signed out. Your videos are safe. Sign in again, then press Resume."]);

    signedIn.gemini = true;
    // Being signed in again is not enough: only Resume starts the work.
    await look();
    expect(hold()).not.toBeNull();
    await h.pipeline.releaseHold();
    await drain();
    expect(sources(ids)).toEqual(["antigravity-cli", "antigravity-cli", "antigravity-cli"]);
    expect(h.pipeline.mustGetBatch(batchId)).toMatchObject({ state: "done", cliCallsUsed: recorded() });
  });

  it("does not pause again after the user went on without Gemini", async () => {
    const { ids, batchId } = await firstOfThree();
    signedIn.gemini = false;
    await look();
    await h.pipeline.releaseHold();
    await look();
    await restart();
    expect(hold()).toBeNull();
    await finish(batchId);
    expect(sources(ids)).toEqual(["antigravity-cli", "claude-frames", "claude-frames"]);
    expect(messages(PAUSED)).toHaveLength(1);
  });

  it("does not pause a batch that was started without Gemini, until it is signed in and lost again", async () => {
    signedIn.gemini = false;
    const batch = await h.pipeline.startBatch(await loadThree());
    await look();
    expect(hold()).toBeNull();
    signedIn.gemini = true;
    await look();
    signedIn.gemini = false;
    await look();
    expect(hold()).toMatchObject({ reason: "sign-in-lost", engine: "antigravity-cli" });
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("running");
  });

  it("pauses nothing when there is no unfinished batch, and lets the next one start without Gemini", async () => {
    await look();
    signedIn.gemini = false;
    await look();
    expect(hold()).toBeNull();
    signedIn.gemini = true;
    const first = await h.pipeline.startBatch([await load("one")]);
    await drain();
    expect(h.pipeline.mustGetBatch(first.id).state).toBe("done");
    signedIn.gemini = false;
    await look();
    const second = await h.pipeline.startBatch([await load("two")]);
    await drain();
    expect(hold()).toBeNull();
    expect(h.pipeline.mustGetBatch(second.id).state).toBe("done");
  });

  it("does not take a Gemini that can't be asked for a signed-out one", async () => {
    await firstOfThree();
    const usual = h.agy;
    h.agy = (call) => (isStatus(call) ? result({ exitCode: null, timedOut: true }) : usual(call));
    await look();
    expect(hold()).toBeNull();
  });

  it("asks about Gemini too when Resume answers a pause for Claude", async () => {
    const { ids, batchId } = await firstOfThree();
    signedIn = { claude: false, gemini: false };
    setHold(h.db, "sign-in-lost", "claude-cli", h.clock);
    await look();
    expect(hold()?.engine).toBe("claude-cli");
    signedIn.claude = true;
    await h.pipeline.releaseHold();
    expect(hold()).toMatchObject({ reason: "sign-in-lost", engine: "antigravity-cli" });
    expect(messages("Work goes on.")).toEqual([]);
    await drain();
    expect(sources(ids)).toEqual(["antigravity-cli", null, null]);
    await h.pipeline.releaseHold();
    await drain();
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("done");
    expect(messages("Work goes on.")).toHaveLength(1);
  });

  it.each([
    ["listening", "seo"],
    ["the caption timing", "editor"],
    ["the review", "rvs"],
  ] as const)("puts a step back that had already begun when the check ran, before %s", async (_what, bot) => {
    if (bot === "editor") saveBotSettings(h.db, "editor", { ...DEFAULT_EDITOR, burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, enabled: true } });
    if (bot === "rvs") saveBotSettings(h.db, "rvs", { ...DEFAULT_RVS, assignedEngine: "antigravity-cli" });
    const batch = await h.pipeline.startBatch([await load("one")]);
    while (openJobs(batch.id)[0]?.bot !== bot && (await worker.runOnce())) {
      // up to that step
    }
    signedIn.gemini = false;
    await look();
    clearHold(h.db); // As if the worker had taken the step just before the pause.
    const before = { calls: workCalls().length, used: used(batch.id) };
    await worker.runOnce();
    expect(hold()).toMatchObject({ reason: "sign-in-lost", engine: "antigravity-cli" });
    expect(openJobs(batch.id)).toMatchObject([{ bot, state: "queued", attempts: 0 }]);
    // No call was made, so there is none to give back.
    expect({ calls: workCalls().length, used: used(batch.id) }).toEqual(before);
    signedIn.gemini = true;
    await h.pipeline.releaseHold();
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done", cliCallsUsed: recorded() });
  });

  it("goes on as before when the stored note about Gemini can't be read", async () => {
    await firstOfThree();
    expect(inUse()).toBe("true");
    h.db.exec("PRAGMA ignore_check_constraints = ON");
    h.db.exec("UPDATE app_settings SET value_json = '{oops' WHERE key = 'counts-on-gemini'");
    signedIn.gemini = false;
    await look();
    expect(hold()).toBeNull();
    signedIn.gemini = true;
    await look();
    expect(inUse()).toBe("true");
  });
});

describe("usage credits that are on in the Claude account", () => {
  const says = (extra: unknown): void => {
    planReport = () => result({ stdout: claudeUsage({ extra }) });
  };
  const questions = (): number => h.calls.filter(isPlanQuestion).length;
  const wait = (minutes: number): void => {
    h.clock = new Date(h.clock.getTime() + minutes * 60_000);
  };
  const batches = (): number => h.db.prepare("SELECT id FROM batches").all().length;
  const REASON = "Work is paused because usage credits (extra usage) are on in Claude. Your videos are safe.";

  it("stop a batch before its first prompt, and it starts once they are off", async () => {
    const id = await load("one");
    says(extraUsage(true));
    await expect(h.pipeline.startBatch([id])).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/^Usage credits \(also called extra usage\) are on in Claude.*Turn off "Usage credits" in Claude under Settings > Usage, at https:\/\/claude\.ai\/settings\/usage/) as string,
    });
    expect(batches()).toBe(0);
    expect(workCalls()).toEqual([]);
    expect(getVideo(h.db, id)?.status).toBe("queued");
    // Nothing has begun, so there is nothing to pause.
    expect(hold()).toBeNull();

    // Trying again is enough: the user doesn't have to wait until the last answer is old.
    says(extraUsage(false));
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
  });

  it.each([
    ["off", extraUsage(false)],
    ["missing from the report", undefined],
    ["in a shape that can't be read", { enabled: true }],
  ])("don't stand in the way when they are %s", async (_what, extra) => {
    says(extra);
    const batch = await h.pipeline.startBatch([await load("one")]);
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done", cliCallsUsed: 3 });
    // One question was enough for the whole batch, and it cost the batch nothing.
    expect(questions()).toBe(1);
  });

  it("are not asked about before every call or every batch", async () => {
    const one = await load("one");
    const two = await load("two");
    await h.pipeline.startBatch([one]);
    await drain();
    wait(5);
    await h.pipeline.startBatch([two]);
    await drain();
    expect(questions()).toBe(1);
  });

  it.each([
    ["the review", "rvs", isReview],
    ["the captions", "seo", isWriting],
    ["still frames", "seo", isFrames],
  ] as const)("pause a running batch before the next call to Claude, at %s, and nothing is lost", async (_what, bot, kind) => {
    if (kind === isFrames) signedIn.gemini = false;
    const ids = [await load("one"), await load("two")];
    const batch = await h.pipeline.startBatch(ids);
    // The user turns them on while video 1 has this step. The answer from the start is old by then.
    loseAt = (call) => {
      if (nth(1, kind)(call)) {
        says(extraUsage(true));
        wait(10);
      }
      return false;
    };
    await drain();
    const at = h.clock.toISOString();
    expect(hold()).toEqual({ reason: "extra-usage", engine: "claude-cli", at });
    const calls = claudeWork().length;
    expect(claudeWork().at(-1)).toSatisfy(kind);
    expect(used(batch.id)).toBe(workCalls().length);
    expect(recorded()).toBe(workCalls().length);
    expect(statuses(ids)).not.toContain("failed");
    expect(openJobs(batch.id).every((j) => j.bot === bot && j.state === "queued" && j.attempts === 0)).toBe(true);
    expect(messages(PAUSED)).toEqual([`${REASON} Turn them off in Claude under Settings > Usage, then press Resume.`]);

    // A restart changes nothing, and neither does Resume while they are on.
    await restart();
    await expect(h.pipeline.releaseHold()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/^Claude isn't ready, so work stays paused\. Usage credits \(also called extra usage\) are on/) as string });
    await expect(h.pipeline.startBatch(ids)).rejects.toMatchObject({ status: 409, message: `${REASON} Press Resume first.` });
    await drain();
    expect(hold()).toEqual({ reason: "extra-usage", engine: "claude-cli", at });
    expect(claudeWork()).toHaveLength(calls);

    // Turning them off is not enough either: only Resume starts the work.
    says(extraUsage(false));
    loseAt = () => false;
    await drain();
    expect(claudeWork()).toHaveLength(calls);
    await h.pipeline.releaseHold();
    expect(hold()).toBeNull();
    await finish(batch.id);
    expect(statuses(ids)).toEqual(["ready", "ready"]);
  });

  it("are asked about before the first call after a restart", async () => {
    const batch = await h.pipeline.startBatch([await load("one")]);
    says(extraUsage(true));
    await restart();
    await finishOrPause();
    expect(hold()?.reason).toBe("extra-usage");
    expect(claudeWork()).toEqual([]);
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("running");
  });

  it("don't stop Gemini, but Claude does not take over its work", async () => {
    saveBotSettings(h.db, "rvs", { ...DEFAULT_RVS, assignedEngine: "antigravity-cli" });
    saveBotSettings(h.db, "seo", { ...DEFAULT_SEO, assignedEngine: "antigravity-cli" });
    const batch = await h.pipeline.startBatch([await load("one")]);
    says(extraUsage(true));
    wait(10);
    // Gemini can't start any more, so its review would fall to Claude.
    h.agyConfig = JSON.stringify({ userSettings: { useAiCredits: true } });
    await drain();
    expect(claudeWork()).toEqual([]);
    expect(hold()?.reason).toBe("extra-usage");
    expect(openJobs(batch.id)).toMatchObject([{ bot: "rvs", state: "queued", attempts: 0 }]);
  });

  /** Runs the restarted worker until it has nothing left to do. */
  async function finishOrPause(): Promise<void> {
    worker.kick();
    await expect.poll(() => hold() !== null || !hasWork(), { timeout: 10_000 }).toBe(true);
    await worker.whenIdle();
  }
  const hasWork = (): boolean => h.db.prepare("SELECT 1 FROM jobs WHERE state IN ('queued','running')").get() !== undefined;
});

describe("what a tool printed", () => {
  const everything = (): string => {
    const tables = h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => String(t["name"]));
    return JSON.stringify([tables.map((t) => h.db.prepare(`SELECT * FROM "${t}"`).all()), eventsAfter(h.db, 0, 500)]);
  };
  const expectNothingPrivate = (): void => {
    for (const text of PRIVATE) expect(everything()).not.toContain(text);
  };

  it.each([
    ["Gemini", "in words the app knows", isListening, GEMINI_LOST],
    ["Gemini", "in other words", isListening, result({ exitCode: 1, stderr: NEW_WORDS })],
    ["Gemini", "in other words as its answer", isListening, result({ exitCode: 1, stdout: JSON.stringify({ status: "ERROR", error: NEW_WORDS }) })],
    ["Claude", "in other words", isWriting, result({ exitCode: 1, stderr: NEW_WORDS })],
    ["Claude", "in other words as its answer", isWriting, result({ exitCode: 1, stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: NEW_WORDS }) })],
  ] as const)("pauses work and is not kept when %s's sign-in is lost %s", async (name, _how, kind, printed) => {
    lostWords = { claude: printed, gemini: printed };
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    loseAt = kind;
    await drain();
    expect(hold()).toMatchObject({ reason: "sign-in-lost", engine: name === "Claude" ? "claude-cli" : "antigravity-cli" });
    expect(openJobs(batch.id)).toMatchObject([{ state: "queued", attempts: 0 }]);
    expect(workCalls().filter(kind)).toHaveLength(1);
    expect(everything()).toContain("The CLI is not signed in.");
    expectNothingPrivate();
  });

  it("is not kept when the step fails for another reason", async () => {
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    const failure = result({ exitCode: 1, stderr: NEW_WORDS });
    h.agy = (call) => (isListening(call) ? failure : answer(call));
    h.claude = (call) => (isWriting(call) ? failure : answer(call));
    await drain();
    expect(hold()).toBeNull();
    // Gemini was replaced by still frames, and the captions could not be written.
    expect(getTranscript(h.db, id)?.source).toBe("claude-frames");
    expect(jobsForBatch(h.db, batch.id).find((j) => j.state === "failed")?.lastError).toContain("The CLI ended without an answer");
    expectNothingPrivate();
  });
});

describe("the stored hold", () => {
  it("is set, read back and cleared", () => {
    expect(hold()).toBeNull();
    const made = setHold(h.db, "disconnect", "antigravity-cli", h.clock);
    expect(made).toEqual({ reason: "disconnect", engine: "antigravity-cli", at: h.clock.toISOString() });
    expect(hold()).toEqual(made);
    clearHold(h.db);
    expect(hold()).toBeNull();
  });

  it.each(["{oops", "null", "{}", '{"reason":"other","engine":"claude-cli","at":"2026-12-21T02:00:00.000Z"}'])("still counts when it reads %s, and is logged once", async (text) => {
    const id = await load("one");
    const batch = await h.pipeline.startBatch([id]);
    store(text);
    await drain();
    await restart();
    await drain();
    expect(jobsForBatch(h.db, batch.id)).toMatchObject([{ bot: "loader", state: "queued", attempts: 0 }]);
    expect(messages("Powsy couldn't read why work was paused")).toHaveLength(1);
    await expect(h.pipeline.startBatch([id])).rejects.toMatchObject({ status: 409 });

    await h.pipeline.releaseHold();
    await finish(batch.id);
  });

  it("keeps waiting for Claude when Gemini is lost as well", async () => {
    await h.pipeline.startBatch([await load("one")]);
    loseAt = (call) => {
      if (!isListening(call)) return false;
      setHold(h.db, "disconnect", "claude-cli", h.clock);
      return true;
    };
    await drain();
    expect(hold()).toMatchObject({ reason: "disconnect", engine: "claude-cli" });
    expect(messages(PAUSED)).toEqual([expect.stringContaining("because you asked to sign out of Claude")]);
  });

  it("is saved together with the job and the budget, or not at all", async () => {
    const batch = await h.pipeline.startBatch([await load("one")]);
    h.db.exec("CREATE TEMP TRIGGER no_hold BEFORE INSERT ON app_settings WHEN NEW.key = 'hold' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    loseAt = isReview;
    await expect(drain()).rejects.toThrow("disk full");
    expect(used(batch.id)).toBe(1);
    expect(openJobs(batch.id)).toMatchObject([{ bot: "rvs", state: "running", attempts: 1 }]);
    expect(messages(PAUSED)).toEqual([]);
    expect(worker.isRunning()).toBe(false);
  });

  it("never gives back more calls than were used", async () => {
    const { id } = await h.pipeline.startBatch([await load("one")]);
    expect(claimCliCall(h.db, id)).toBe(true);
    giveBackCliCall(h.db, id);
    giveBackCliCall(h.db, id);
    expect(used(id)).toBe(0);
  });
});

describe("Resume", () => {
  it("does nothing, and starts nothing, when work isn't paused", async () => {
    await h.pipeline.releaseHold();
    expect(h.calls).toEqual([]);
    expect(messages("Work goes on.")).toEqual([]);
  });

  it("says which API key is in the way", async () => {
    setHold(h.db, "sign-in-lost", "claude-cli", h.clock);
    const blocked = readyReport(true);
    h.check = () => ({
      ...blocked,
      ready: false,
      engines: { "claude-cli": false, "antigravity-cli": false },
      checks: [{ id: "api-keys-env", label: "keys", required: true, status: "fail", detail: "ANTHROPIC_API_KEY is set.", fix: "Remove it." }],
    });
    await expect(h.pipeline.releaseHold()).rejects.toMatchObject({ status: 409, message: "Claude isn't ready, so work stays paused. ANTHROPIC_API_KEY is set." });
    expect(hold()).not.toBeNull();
  });

  it("leaves a newer pause alone", async () => {
    setHold(h.db, "sign-in-lost", "antigravity-cli", h.clock);
    h.check = () => {
      setHold(h.db, "disconnect", "claude-cli", h.clock);
      return h.report;
    };
    await expect(h.pipeline.releaseHold()).rejects.toMatchObject({ status: 409 });
    expect(hold()).toMatchObject({ reason: "disconnect", engine: "claude-cli" });
  });

  it("works when it is pressed twice at once", async () => {
    setHold(h.db, "sign-in-lost", "claude-cli", h.clock);
    await Promise.all([h.pipeline.releaseHold(), h.pipeline.releaseHold()]);
    expect(hold()).toBeNull();
    expect(messages("Work goes on.")).toHaveLength(1);
  });
});

describe("starting a batch", () => {
  const batches = (): number => h.db.prepare("SELECT id FROM batches").all().length;

  it("looks at the engines again instead of trusting the last check", async () => {
    await monitor.run({ deep: false });
    expect(h.report.ready).toBe(true);
    const id = await load("one");
    signedIn.claude = false;
    await expect(h.pipeline.startBatch([id])).rejects.toThrow(/The engine check found problems/);
    expect(batches()).toBe(0);
    expect(workCalls()).toEqual([]);
  });

  it("is refused while work is paused, before any program starts", async () => {
    const id = await load("one");
    setHold(h.db, "sign-in-lost", "antigravity-cli", h.clock);
    const before = h.calls.length;
    await expect(h.pipeline.startBatch([id])).rejects.toMatchObject({ status: 409, message: "Work is paused because Gemini was signed out. Your videos are safe. Press Resume first." });
    expect(h.calls).toHaveLength(before);
    expect(batches()).toBe(0);
  });

  it("is refused when work is paused during the engine check", async () => {
    const id = await load("one");
    h.check = () => {
      setHold(h.db, "disconnect", "claude-cli", h.clock);
      return h.report;
    };
    await expect(h.pipeline.startBatch([id])).rejects.toMatchObject({ status: 409 });
    expect(batches()).toBe(0);
    expect(getVideo(h.db, id)?.status).toBe("queued");
  });

  it.each([["with the videos named", true], ["for every waiting video", false]])("takes a video once when two starts wait for the check, %s", async (_what, named) => {
    const id = await load("one");
    const waiting: (() => void)[] = [];
    h.check = () => new Promise((resolve) => waiting.push(() => { resolve(h.report); }));
    const requested = named ? [id] : undefined;
    const first = h.pipeline.startBatch(requested);
    const second = h.pipeline.startBatch(requested);
    await expect.poll(() => waiting.length).toBe(2);
    waiting[0]?.();
    await first;
    waiting[1]?.();
    await expect(second).rejects.toMatchObject({ status: 409 });
    expect(batches()).toBe(1);
    expect(jobsForBatch(h.db, (await first).id)).toHaveLength(1);
  });
});

describe("waiting for the current step", () => {
  it("knows when a job is running, and lets it end while work is paused", async () => {
    expect(worker.isRunning()).toBe(false);
    await expect(worker.whenIdle()).resolves.toBe(true);

    const batch = await h.pipeline.startBatch([await load("one"), await load("two")]);
    const seen: boolean[] = [];
    const idle: Promise<boolean>[] = [];
    loseAt = (call) => {
      if (isReview(call) && idle.length === 0) {
        seen.push(worker.isRunning());
        setHold(h.db, "disconnect", "claude-cli", h.clock);
        idle.push(worker.whenIdle());
      }
      return false;
    };
    worker.kick();
    await expect.poll(() => idle.length).toBe(1);
    expect(await idle[0]).toBe(true);
    expect(seen).toEqual([true]);
    expect(worker.isRunning()).toBe(false);
    // The review that was running is complete; the next one never started.
    expect(jobsForBatch(h.db, batch.id).filter((j) => j.bot === "rvs").map((j) => j.state)).toEqual(["done", "queued"]);
    worker.kick();
    await worker.whenIdle();
    expect(h.calls.filter(isReview)).toHaveLength(1);
  });

  it("says when it ended only because the app is closing", async () => {
    await h.pipeline.startBatch([await load("one")]);
    const idle: Promise<boolean>[] = [];
    loseAt = (call) => {
      if (isReview(call)) {
        idle.push(worker.whenIdle());
        void worker.stop();
      }
      return false;
    };
    worker.kick();
    await expect.poll(() => idle.length).toBe(1);
    expect(await idle[0]).toBe(false);
  });
});
