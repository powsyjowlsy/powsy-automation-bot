import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BATCH_STAGES, DEFAULT_LOADER, DEFAULT_MANAGER, DEFAULT_POSTING, DEFAULT_SEO, type Batch, type PipelineEvent } from "@powsy/shared";
import { appendLog, eventsAfter } from "../src/db/botLog.js";
import { editsForVideo, finalEdit } from "../src/media/edits.js";
import { resolveInside } from "../src/media/paths.js";
import { ingestUpload } from "../src/media/upload.js";
import { captionsFor as storedCaptions, getTranscript, getVideo, setVideoStatus } from "../src/media/videos.js";
import { PipelineRequestError } from "../src/pipeline/orchestrator.js";
import { postsForVideos } from "../src/pipeline/posts.js";
import { jobsForBatch } from "../src/pipeline/queue.js";
import { Worker } from "../src/pipeline/worker.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";
import { saveAppSettings } from "../src/settings/appSettings.js";
import { loadBotSettings, saveBotSettings } from "../src/settings/botSettings.js";
import { MIGRATIONS, runMigrations } from "../src/db/migrations.js";
import { UNDERSTOOD, agyOk, captionsFor, claudeOk, captionParts, connectionsFor, createHarness, installToolsFor, isReview, readyReport, result, type Harness } from "./harness.js";

let h: Harness;

beforeEach(() => {
  h = createHarness();
  const posting = { ...DEFAULT_POSTING, platforms: { ...DEFAULT_POSTING.platforms, instagram: { enabled: true, accountLabel: null } } };
  expect(saveBotSettings(h.db, "posting", posting).ok).toBe(true);
  h.claude = () => claudeOk(captionsFor(["tiktok", "instagram"]));
});

afterEach(() => {
  h.cleanup();
});

async function load(name = "clip.mp4", bytes = "video-bytes-1"): Promise<string> {
  const r = await ingestUpload(
    { db: h.db, dataDir: h.dataDir, loader: DEFAULT_LOADER, run: h.run, findExecutable: h.findExecutable, now: () => h.clock, maxBytes: 1024 * 1024 },
    name,
    Readable.from([Buffer.from(bytes)]),
  );
  if (!r.ok) throw new Error(r.error);
  return r.video.id;
}

async function drain(): Promise<Batch["state"]> {
  const worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });
  for (let i = 0; i < 50 && (await worker.runOnce()); i++) {
    // run every due job
  }
  return "done";
}

/** Calls to a program, apart from RVS Revise's review of each clip. */
const callsTo = (bin: string) => h.calls.filter((c) => c.command === `/bin/${bin}` && !isReview(c));

describe("pipeline", () => {
  it("runs a video end to end: audio, Gemini listening, captions, slots, audit, handoff", async () => {
    const id = await load();
    const started = await h.pipeline.startBatch(undefined);
    expect(started).toMatchObject({ state: "running", stage: "loader", videoIds: [id], cliCallsBudget: 40 });
    await drain();

    const batch = h.pipeline.mustGetBatch(started.id);
    expect(batch).toMatchObject({ state: "done", stage: "finished", cliCallsUsed: 3 });
    expect(batch.audit?.ok).toBe(true);

    const video = getVideo(h.db, id);
    expect(video?.status).toBe("ready");
    expect(video?.audioPath).toBe(path.join(h.dataDir, "audio", `${id}.wav`));
    expect(getTranscript(h.db, id)).toMatchObject({ source: "antigravity-cli", language: "tl-en", text: UNDERSTOOD.transcript });

    // Gemini got the video file itself by name, from inside its folder, standalone.
    const agy = callsTo("agy")[0];
    expect(agy?.cwd).toBe(path.join(h.dataDir, "staging"));
    expect(agy?.args[1]).toContain(`@${id}.mp4`);
    expect(agy?.args).toContain("--no-server");
    // Claude wrote the captions from the transcript, sent on stdin, with no tools.
    const claude = callsTo("claude")[0];
    expect(claude?.stdin).toContain(UNDERSTOOD.transcript);
    expect(claude?.args).not.toContain("--bare");

    expect(storedCaptions(h.db, id).map((c) => [c.platform, c.hashtags])).toEqual([
      ["instagram", ["#bamboo", "#EcoFriendly"]],
      ["tiktok", ["#bamboo", "#EcoFriendly"]],
    ]);
    // Monday 12:00 Manila, Instagram 10 minutes later.
    expect(postsForVideos(h.db, [id]).map((p) => `${p.platform}@${p.scheduledAtUtc?.toISOString() ?? ""}`)).toEqual([
      "tiktok@2026-12-21T04:00:00.000Z",
      "instagram@2026-12-21T04:10:00.000Z",
    ]);

    const payload = h.pipeline.handoff(batch.id);
    expect(payload.posts.map((p) => p.scheduleAtLocal)).toEqual(["2026-12-21 12:00", "2026-12-21 12:10"]);
    expect(payload.promptText).toContain(path.join(h.dataDir, "edited", `${id}-1.mp4`));
    expect(h.pipeline.markHanded(batch.id)).toBe(2);
    expect(() => h.pipeline.handoff(batch.id)).toThrow(/Nothing is left/);
    expect(h.db.prepare("SELECT count(*) AS n FROM cli_calls").get()?.["n"]).toBe(3);
    // The clip is edited and reviewed once. Each leaves a finished step in the log.
    expect(h.calls.filter(isReview)).toHaveLength(1);
    const own = eventsAfter(h.db, 0, 500).filter((e) => e.bot === "editor" || e.bot === "rvs");
    expect(own.map((e) => `${e.bot}:${e.kind}:${e.message}`)).toEqual([
      "editor:queued:Queued.",
      "editor:started:Editing clip.mp4.",
      "editor:done:Edited: 0:13, no cuts.",
      "rvs:queued:Queued.",
      "rvs:started:Reviewing clip.mp4.",
      "rvs:done:Review passed.",
    ]);
    expect(editsForVideo(h.db, id, 20)).toMatchObject([{ batchId: batch.id, attempt: 1, state: "passed", outputPath: path.join(h.dataDir, "edited", `${id}-1.mp4`), plan: { mode: "edit", sourceDurationMs: 12_500 }, review: { outcome: "passed", engine: "claude-cli" } }]);
  });

  it("marks as handed only the posts Hand to Claude lists", async () => {
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    // Instagram is switched off after the run, so the handoff no longer lists it.
    expect(saveBotSettings(h.db, "posting", DEFAULT_POSTING).ok).toBe(true);
    expect(h.pipeline.handoff(batch.id).posts.map((p) => p.platform)).toEqual(["tiktok"]);
    expect(h.pipeline.markHanded(batch.id)).toBe(1);
    expect(postsForVideos(h.db, [id]).map((p) => `${p.platform}:${p.status}`)).toEqual(["tiktok:handed", "instagram:planned"]);
    expect(h.pipeline.markHanded(batch.id)).toBe(0);
  });

  it("runs a failed video again when it is picked for Run selected", async () => {
    const id = await load();
    setVideoStatus(h.db, id, "failed", h.clock);
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done" });
    expect(getVideo(h.db, id)?.status).toBe("ready");
  });

  it("refuses to mark posts of a batch that hasn't passed its audit", async () => {
    saveBotSettings(h.db, "manager", { ...DEFAULT_MANAGER, executionMode: "step-by-step" });
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    expect(() => h.pipeline.markHanded(batch.id)).toThrow(/hasn't finished its audit/);
  });

  it("falls back to Claude on still frames when Gemini isn't ready", async () => {
    h.report = readyReport(false);
    h.claude = (call) =>
      call.args.includes("Read")
        ? claudeOk({ transcript: "ignored", language: "en", onScreen: "A bamboo toothbrush on a sink." })
        : claudeOk(captionsFor(["tiktok", "instagram"]));
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();

    expect(callsTo("agy")).toEqual([]);
    const frames = callsTo("claude")[0];
    expect(frames?.args).toEqual(expect.arrayContaining(["--tools", "Read"]));
    expect(frames?.cwd).toBe(path.join(h.dataDir, "work", id, "frames"));
    expect(readdirSync(path.join(h.dataDir, "work", id, "frames")).length).toBe(6);
    // Claude can't hear, so whatever it says about speech is dropped.
    expect(getTranscript(h.db, id)).toMatchObject({ source: "claude-frames", text: "", language: "none" });
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
  });

  it("uses Claude's frames when Gemini can't start, and stays on Claude until the next check", async () => {
    // Paid credits were switched on after the last check.
    h.agySettings = JSON.stringify({ useG1Credits: true });
    h.claude = (call) =>
      call.args.includes("Read") ? claudeOk({ transcript: "", language: "none", onScreen: "A sink." }) : claudeOk(captionsFor(["tiktok", "instagram"]));
    const first = await load("one.mp4", "bytes-1");
    const second = await load("two.mp4", "bytes-2");
    const batch = await h.pipeline.startBatch([first, second]);
    await drain();

    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
    expect(getTranscript(h.db, first)?.source).toBe("claude-frames");
    expect(getTranscript(h.db, second)?.source).toBe("claude-frames");
    // One failed start is enough: the second video doesn't try Gemini again.
    expect(callsTo("agy")).toEqual([]);
    const logs = h.db.prepare("SELECT message FROM bot_log WHERE message LIKE 'Gemini couldn''t start%'").all();
    expect(logs.length).toBe(1);

    // A new engine check (here: a fresh report object) lets Gemini try again.
    h.report = readyReport(true);
    h.agySettings = null;
    const third = await load("three.mp4", "bytes-3");
    await h.pipeline.startBatch([third]);
    await drain();
    expect(getTranscript(h.db, third)?.source).toBe("antigravity-cli");
  });

  it("uses Claude's frames for one video when Gemini keeps failing on it", async () => {
    h.agy = () => result({ timedOut: true, exitCode: null });
    h.claude = (call) =>
      call.args.includes("Read") ? claudeOk({ transcript: "", language: "none", onScreen: "A sink." }) : claudeOk(captionsFor(["tiktok", "instagram"]));
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    expect(getTranscript(h.db, id)?.source).toBe("claude-frames");
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
    // The default retry cap applies to Gemini too, and every try counts.
    expect(callsTo("agy").filter((c) => c.args[0] === "-p").length).toBe(DEFAULT_MANAGER.maxRetriesPerBot + 1);
  });

  it("writes captions with Claude when the SEO bot is set to Gemini and Gemini can't start", async () => {
    saveBotSettings(h.db, "seo", { ...DEFAULT_SEO, assignedEngine: "antigravity-cli", modelHint: "gemini-pro" });
    // The first agy call (understanding) works; then paid credits are switched on.
    h.agy = () => {
      h.agySettings = JSON.stringify({ useG1Credits: true });
      return agyOk(UNDERSTOOD);
    };
    const id = await load();
    await h.pipeline.startBatch([id]);
    await drain();
    expect(callsTo("agy")).toHaveLength(1);
    expect(getVideo(h.db, id)?.status).toBe("ready");
    const claudeCaption = callsTo("claude")[0];
    expect(claudeCaption?.stdin).toContain(UNDERSTOOD.transcript);
    // Gemini's model name isn't passed to Claude.
    expect(claudeCaption?.args).not.toContain("gemini-pro");
  });

  it("tries the WAV when Gemini can't hear the video", async () => {
    let n = 0;
    h.agy = () => (n++ === 0 ? agyOk({ ...UNDERSTOOD, transcript: "CANNOT_HEAR" }) : agyOk(UNDERSTOOD));
    const id = await load();
    await h.pipeline.startBatch([id]);
    await drain();
    expect(callsTo("agy").map((c) => c.args[1]?.includes(`@${id}.wav`))).toEqual([false, true]);
    expect(getTranscript(h.db, id)?.source).toBe("antigravity-cli");
  });

  it("asks once for a rewrite when a caption is too long", async () => {
    let n = 0;
    h.claude = () =>
      n++ === 0
        ? claudeOk({ posts: [{ platform: "tiktok", caption: "x".repeat(3000), hashtags: [] }, { platform: "instagram", caption: "ok", hashtags: [] }] })
        : claudeOk(captionsFor(["tiktok", "instagram"]));
    const id = await load();
    await h.pipeline.startBatch([id]);
    await drain();
    expect(callsTo("claude").length).toBe(2);
    expect(callsTo("claude")[1]?.stdin).toContain("Your last answer broke these limits");
    expect(getVideo(h.db, id)?.status).toBe("ready");
  });

  it("adds the disclosure to every caption in Affiliate mode", async () => {
    saveAppSettings(h.db, { affiliateMode: true });
    saveBotSettings(h.db, "seo", { ...DEFAULT_SEO, affiliate: { productName: "Brush", affiliateUrlOrCode: "POWSY10", disclosureTag: "#ad", ctaStyle: "direct" } });
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    expect(storedCaptions(h.db, id).every((c) => c.caption.startsWith("#ad ") && c.caption.includes("Code: POWSY10"))).toBe(true);
    expect(callsTo("claude")[0]?.stdin).toContain("Affiliate mode is on");
    const payload = h.pipeline.handoff(batch.id);
    expect(payload.posts.every((p) => p.disclosure === "#ad")).toBe(true);
  });

  it("parks a job on a quota limit and resumes after the reset", async () => {
    const reset = new Date("2026-12-21T03:00:00.000Z");
    let limited = true;
    h.claude = () =>
      limited
        ? result({ exitCode: 1, stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: `Claude AI usage limit reached|${reset.getTime() / 1000}` }) })
        : claudeOk(captionsFor(["tiktok", "instagram"]));
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    const seo = jobsForBatch(h.db, batch.id).find((j) => j.bot === "seo");
    expect(seo).toMatchObject({ state: "parked", runAfter: reset.toISOString(), attempts: 0 });
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("running");

    limited = false;
    h.clock = new Date(reset.getTime() + 1000);
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id).state).toBe("done");
    // The transcript from before the limit was kept, so Gemini was asked only once.
    expect(callsTo("agy").length).toBe(1);
  });

  it("fails the batch when the AI call budget runs out", async () => {
    saveBotSettings(h.db, "manager", { ...DEFAULT_MANAGER, maxCliCallsPerBatch: 1 });
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    await drain();
    const after = h.pipeline.mustGetBatch(batch.id);
    expect(after).toMatchObject({ state: "failed", stage: "seo", cliCallsUsed: 1 });
    expect(after.note).toContain("budget");
    expect(getVideo(h.db, id)?.status).toBe("failed");
  });

  it("passes all 7 stages in order when running everything", async () => {
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    const seen = [batch.stage];
    const worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });
    while (await worker.runOnce()) {
      const stage = h.pipeline.mustGetBatch(batch.id).stage;
      if (stage !== seen.at(-1)) seen.push(stage);
    }
    expect(seen).toEqual([...BATCH_STAGES]);
  });

  it("waits for Continue between all 7 stages in step-by-step mode", async () => {
    saveBotSettings(h.db, "manager", { ...DEFAULT_MANAGER, executionMode: "step-by-step" });
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    for (const stage of ["editor", "rvs", "seo", "scheduler", "manager"] as const) {
      await drain();
      expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "waiting", stage });
      if (stage !== "scheduler" && stage !== "manager") expect(callsTo("agy")).toEqual([]);
      h.pipeline.continueBatch(batch.id);
    }
    await drain();
    expect(h.pipeline.mustGetBatch(batch.id)).toMatchObject({ state: "done", stage: "finished" });
    expect(() => h.pipeline.continueBatch("nope")).toThrow(PipelineRequestError);
  });

  it("refuses to start while an API key is set or nothing is waiting", async () => {
    await expect(h.pipeline.startBatch(undefined)).rejects.toThrow(/No videos are waiting/);
    h.report = { ...readyReport(true), ready: false, checks: [{ id: "api-keys-env", label: "keys", required: true, status: "fail", detail: "ANTHROPIC_API_KEY is set.", fix: "Remove it." }] };
    await load();
    await expect(h.pipeline.startBatch(undefined)).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });

  it("puts jobs cut off by a restart back in the queue", async () => {
    const id = await load();
    const batch = await h.pipeline.startBatch([id]);
    h.db.prepare("UPDATE jobs SET state = 'running' WHERE batch_id = ?").run(batch.id);
    const worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock, pollMs: 60_000 });
    worker.start();
    await worker.stop();
    expect(jobsForBatch(h.db, batch.id).every((j) => j.state !== "running" || j.bot === "loader")).toBe(true);
  });
});

/* ---------- Upload route and SSE ---------- */

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "t-123";
const writeHeaders = { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN, "content-type": "application/octet-stream" };

describe("routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildServer({
      port: PORT,
      db: h.db,
      token: TOKEN,
      clientDistDir: null,
      engines: h.engines,
      dataDir: h.dataDir,
      maxUploadBytes: 64 * 1024,
      run: h.run,
      findExecutable: h.findExecutable,
      now: () => h.clock,
      pipeline: h.pipeline,
      kickWorker: () => undefined,
      ...captionParts(h),
      connections: connectionsFor(h),
      installTools: installToolsFor(h),
      sse: { pollMs: 50, heartbeatMs: 60_000, replay: 2 },
    });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
  });

  const upload = (name: string, body: Buffer, headers: Record<string, string> = writeHeaders) =>
    app.inject({ method: "POST", url: `/api/videos?name=${encodeURIComponent(name)}`, headers, payload: body });

  it("stores an upload, hashes it and refuses the same file twice", async () => {
    const body = Buffer.from("pretend this is an mp4");
    const first = await upload("My Clip.MP4", body);
    expect(first.statusCode).toBe(201);
    const video = first.json<{ id: string; sha256: string; storedPath: string; width: number; durationMs: number }>();
    expect(video.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(video).toMatchObject({ width: 1080, durationMs: 12_500 });
    expect(existsSync(video.storedPath)).toBe(true);
    expect(path.dirname(video.storedPath)).toBe(path.join(h.dataDir, "staging"));

    const again = await upload("copy.mp4", body);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ videoId: video.id });
    expect(readdirSync(path.join(h.dataDir, "staging", ".incoming"))).toEqual([]);
  });

  it("refuses a format the Loader doesn't accept, before reading it", async () => {
    const res = await upload("clip.avi", Buffer.from("x"));
    expect(res.statusCode).toBe(415);
    expect(h.calls).toEqual([]);
  });

  it("refuses a file whose content isn't what its name says", async () => {
    h.probe = () => result({ stdout: JSON.stringify({ streams: [{ codec_type: "video" }], format: { format_name: "matroska,webm" } }) });
    const res = await upload("clip.mp4", Buffer.from("really webm"));
    expect(res.statusCode).toBe(415);
    expect(readdirSync(path.join(h.dataDir, "staging", ".incoming"))).toEqual([]);
  });

  it("refuses a file over the size limit", async () => {
    const res = await upload("big.mp4", Buffer.alloc(70 * 1024, 1));
    expect(res.statusCode).toBe(413);
  });

  it("needs the token to upload", async () => {
    const res = await upload("clip.mp4", Buffer.from("x"), { ...writeHeaders, [TOKEN_HEADER]: "wrong" });
    expect(res.statusCode).toBe(403);
  });

  it("never resolves a folder outside the data folder", () => {
    expect(() => resolveInside(h.dataDir, "../escape")).toThrow(/outside/);
    expect(() => resolveInside(h.dataDir, path.resolve("/elsewhere"))).toThrow(/outside/);
    expect(resolveInside(h.dataDir, "batches/week1")).toBe(path.join(h.dataDir, "batches", "week1"));
  });

  it("saves a video note and the Affiliate switch", async () => {
    const id = await load();
    const json = { ...writeHeaders, "content-type": "application/json" };
    const note = await app.inject({ method: "PUT", url: `/api/videos/${id}/note`, headers: json, payload: { note: "Brand: Kawayan" } });
    expect(note.json()).toEqual({ note: "Brand: Kawayan" });
    const detail = await app.inject({ method: "GET", url: `/api/videos/${id}`, headers: { host: HOST } });
    expect(detail.json()).toMatchObject({ video: { note: "Brand: Kawayan" }, transcript: null, captions: [] });
    const aff = await app.inject({ method: "PUT", url: "/api/app-settings", headers: json, payload: { affiliateMode: true } });
    expect(aff.json()).toEqual({ affiliateMode: true });
    const bad = await app.inject({ method: "PUT", url: "/api/app-settings", headers: json, payload: { affiliateMode: "yes" } });
    expect(bad.statusCode).toBe(400);
  });

  it("starts a batch and reports clear errors", async () => {
    const json = { ...writeHeaders, "content-type": "application/json" };
    const none = await app.inject({ method: "POST", url: "/api/batches", headers: json, payload: {} });
    expect(none.statusCode).toBe(409);
    const id = await load();
    const ok = await app.inject({ method: "POST", url: "/api/batches", headers: json, payload: { videoIds: [id] } });
    expect(ok.statusCode).toBe(201);
    const early = await app.inject({ method: "GET", url: `/api/batches/${ok.json<{ id: string }>().id}/handoff`, headers: { host: HOST } });
    expect(early.statusCode).toBe(409);
  });

  it("streams the Bot log over SSE and resumes from Last-Event-ID", async () => {
    appendLog(h.db, { bot: "system", level: "info", message: "one" });
    appendLog(h.db, { bot: "system", level: "info", message: "two" });
    appendLog(h.db, { bot: "system", level: "info", message: "three" });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as AddressInfo).port;

    const read = (headers: Record<string, string>, until: (events: PipelineEvent[]) => boolean): Promise<PipelineEvent[]> =>
      new Promise((resolve, reject) => {
        const events: PipelineEvent[] = [];
        const reqHttp = http.get({ host: "127.0.0.1", port, path: "/api/log/stream", headers: { host: HOST, ...headers } }, (res) => {
          expect(res.headers["content-type"]).toContain("text/event-stream");
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            buf += chunk;
            for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const data = block.split("\n").find((l) => l.startsWith("data: "));
              if (data !== undefined) events.push(JSON.parse(data.slice(6)) as PipelineEvent);
            }
            if (until(events)) {
              reqHttp.destroy();
              resolve(events);
            }
          });
        });
        reqHttp.on("error", (e) => {
          if (!reqHttp.destroyed) reject(e);
        });
        setTimeout(() => {
          reqHttp.destroy();
          reject(new Error(`timed out with ${events.map((e) => e.message).join(",")}`));
        }, 5000);
      });

    // A fresh client gets the last 2 lines, then new ones live.
    const live = read({}, (e) => e.some((x) => x.message === "four"));
    setTimeout(() => appendLog(h.db, { bot: "seo", level: "warn", kind: "warning", message: "four" }), 100);
    const got = await live;
    expect(got.map((e) => e.message)).toEqual(["two", "three", "four"]);
    expect(got[2]).toMatchObject({ bot: "seo", kind: "warning", level: "warn" });

    const lastId = got[0]?.id ?? 0; // "two"
    const resumed = await read({ "last-event-id": String(lastId) }, (e) => e.length >= 2);
    expect(resumed.map((e) => e.message)).toEqual(["three", "four"]);
  });
});

/* ---------- A database an older version left ---------- */

describe("upgrading in the middle of a batch", () => {
  it("keeps every row, and a batch waiting at captions finishes without edits", async () => {
    h.cleanup();
    h = createHarness(MIGRATIONS.slice(0, 3));
    h.claude = () => claudeOk(captionsFor(["tiktok"]));
    const at = h.clock.toISOString();
    const file = path.join(h.dataDir, "staging", "old.mp4");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "old video");
    h.db.prepare("INSERT INTO videos (id, original_name, sha256, stored_path, size_bytes, duration_ms, status, created_at, updated_at) VALUES ('old', 'old.mp4', ?, ?, 9, 12500, 'processing', ?, ?)").run("c".repeat(64), file, at, at);
    h.db.prepare("INSERT INTO batches (id, state, stage, execution_mode, affiliate_mode, cli_calls_budget, cli_calls_used, created_at, updated_at) VALUES ('b1', 'waiting', 'seo', 'step-by-step', 0, 40, 0, ?, ?)").run(at, at);
    h.db.prepare("INSERT INTO batch_videos (batch_id, video_id, position) VALUES ('b1', 'old', 0)").run();
    h.db.prepare("INSERT INTO edits (id, video_id, attempt, status, created_at, updated_at) VALUES ('e0', 'old', 1, 'passed', ?, ?)").run(at, at);
    h.db.prepare("INSERT INTO posts (id, video_id, platform, scheduled_at_utc, status, created_at, updated_at) VALUES ('p0', 'old', 'facebook', ?, 'posted', ?, ?)").run(at, at, at);
    const rows = (): unknown[] => ["videos", "batches", "batch_videos", "edits", "posts"].map((t) => h.db.prepare(`SELECT * FROM ${t}`).all().length);
    const before = rows();

    expect(runMigrations(h.db)).toEqual(MIGRATIONS.slice(3).map((m) => m.id));
    expect(rows()).toEqual(before);
    expect(h.pipeline.mustGetBatch("b1")).toMatchObject({ state: "waiting", stage: "seo" });

    h.pipeline.continueBatch("b1");
    await drain();
    h.pipeline.continueBatch("b1");
    await drain();
    h.pipeline.continueBatch("b1");
    await drain();
    expect(h.pipeline.mustGetBatch("b1")).toMatchObject({ state: "done", stage: "finished" });
    expect(finalEdit(h.db, "old", "b1")).toBeNull();
    expect(h.pipeline.handoff("b1").posts.map((p) => p.filePath)).toEqual([file]);
    expect(h.db.prepare("SELECT status FROM posts WHERE id = 'p0'").get()).toEqual({ status: "posted" });
    expect(loadBotSettings(h.db, "loader").source).toBe("default");
  });
});
