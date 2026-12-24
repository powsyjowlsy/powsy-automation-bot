import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { DEFAULT_LOADER, VideoEditSchema, VideoEditSummarySchema } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseRange } from "../src/media/clipRoute.js";
import { editsForVideo } from "../src/media/edits.js";
import { ingestUpload } from "../src/media/upload.js";
import { Worker } from "../src/pipeline/worker.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";
import { captionsFor, claudeOk, captionParts, connectionsFor, createHarness, installToolsFor, type Harness } from "./harness.js";

describe("reading a Range header", () => {
  const part = (start: number, end: number) => ({ kind: "part", start, end });
  it.each([
    [undefined, { kind: "whole" }],
    ["bytes=0-99", part(0, 99)],
    ["bytes=100-", part(100, 199)],
    ["bytes=-50", part(150, 199)],
    ["bytes=-500", part(0, 199)],
    ["bytes=150-999", part(150, 199)],
    ["bytes=199-199", part(199, 199)],
    ["bytes=200-", { kind: "unsatisfiable" }],
    ["bytes=500-600", { kind: "unsatisfiable" }],
    ["bytes=-0", { kind: "unsatisfiable" }],
    ["bytes=0-9,20-29", { kind: "whole" }],
    ["bytes=9-1", { kind: "whole" }],
    ["bytes=-", { kind: "whole" }],
    ["bytes=a-b", { kind: "whole" }],
    ["bytes 0-9", { kind: "whole" }],
    ["items=0-9", { kind: "whole" }],
  ])("%s of 200 bytes", (header, expected) => {
    expect(parseRange(header, 200)).toEqual(expected);
  });

  it("can satisfy no range of an empty file", () => {
    expect(parseRange(undefined, 0)).toEqual({ kind: "whole" });
    expect(parseRange("bytes=0-", 0)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=-5", 0)).toEqual({ kind: "unsatisfiable" });
  });
});

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const BYTES = Buffer.from(Array.from({ length: 200 }, (_, i) => i));
const ListSchema = z.object({ videos: z.array(z.looseObject({ id: z.string(), edit: VideoEditSummarySchema.nullable() })) });
const DetailSchema = z.object({ video: z.looseObject({ edit: VideoEditSummarySchema.nullable() }), edits: z.array(z.looseObject({})) });

let h: Harness;
let app: FastifyInstance;

beforeEach(async () => {
  h = createHarness();
  h.claude = () => claudeOk(captionsFor(["tiktok"]));
  app = await buildServer({
    port: PORT,
    db: h.db,
    token: "t-123",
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
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  h.cleanup();
});

async function load(n = 1): Promise<string> {
  const r = await ingestUpload(
    { db: h.db, dataDir: h.dataDir, loader: DEFAULT_LOADER, run: h.run, findExecutable: h.findExecutable, now: () => h.clock, maxBytes: 1024 * 1024 },
    `clip${n}.mp4`,
    Readable.from([Buffer.from(`video-bytes-${n}`)]),
  );
  if (!r.ok) throw new Error(r.error);
  return r.video.id;
}

async function runBatch(ids: string[]): Promise<void> {
  await h.pipeline.startBatch(ids);
  const worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });
  for (let i = 0; i < 80 && (await worker.runOnce()); i++) {
    // run every due job
  }
}

/** One edited video whose clip holds 200 known bytes. */
async function edited(): Promise<{ id: string; editId: string; file: string; url: string }> {
  const id = await load();
  await runBatch([id]);
  const edit = editsForVideo(h.db, id, 1)[0];
  if (edit?.outputPath == null) throw new Error("No clip was made.");
  writeFileSync(edit.outputPath, BYTES);
  return { id, editId: edit.id, file: edit.outputPath, url: `/api/videos/${id}/edits/${edit.id}/clip` };
}

const get = (url: string, range?: string, method: "GET" | "HEAD" = "GET") => app.inject({ method, url, headers: { host: HOST, ...(range === undefined ? {} : { range }) } });

describe("the clip route", () => {
  it("sends the whole clip when no range is asked for", async () => {
    const { url } = await edited();
    const res = await get(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({ "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "private, no-cache", "content-length": "200" });
    expect(res.rawPayload).toEqual(BYTES);
  });

  it.each([
    ["bytes=0-99", 0, 99],
    ["bytes=100-", 100, 199],
    ["bytes=-50", 150, 199],
  ])("sends %s", async (range, start, end) => {
    const { url } = await edited();
    const res = await get(url, range);
    expect(res.statusCode).toBe(206);
    expect(res.headers).toMatchObject({ "content-range": `bytes ${start}-${end}/200`, "content-length": String(end - start + 1), "content-type": "video/mp4" });
    expect(res.rawPayload).toEqual(BYTES.subarray(start, end + 1));
  });

  it("answers 416 past the end and for any range of an empty file", async () => {
    const { url, file } = await edited();
    const past = await get(url, "bytes=200-");
    expect(past.statusCode).toBe(416);
    expect(past.headers["content-range"]).toBe("bytes */200");

    writeFileSync(file, "");
    const empty = await get(url, "bytes=0-");
    expect(empty.statusCode).toBe(416);
    expect(empty.headers["content-range"]).toBe("bytes */0");
    const whole = await get(url);
    expect([whole.statusCode, whole.headers["content-length"], whole.rawPayload.length]).toEqual([200, "0", 0]);
  });

  it.each(["bytes=0-9,20-29", "bytes=nonsense"])("sends the whole file for %s", async (range) => {
    const { url } = await edited();
    const res = await get(url, range);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload).toEqual(BYTES);
  });

  it("answers HEAD with the headers and no body", async () => {
    const { url } = await edited();
    const res = await get(url, undefined, "HEAD");
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({ "content-type": "video/mp4", "content-length": "200", "accept-ranges": "bytes" });
    expect(res.rawPayload.length).toBe(0);
  });

  const refused = async (url: string): Promise<void> => {
    const res = await get(url);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "No such clip." });
  };

  it("refuses an edit of another video, unknown ids and a deleted clip", async () => {
    const { id, editId, file, url } = await edited();
    const other = await load(2);
    await refused(`/api/videos/${other}/edits/${editId}/clip`);
    await refused(`/api/videos/nobody/edits/${editId}/clip`);
    await refused(`/api/videos/${id}/edits/nothing/clip`);
    await refused(`/api/videos/${id}/edits/bad%20id/clip`);
    rmSync(file);
    await refused(url);
  });

  it("refuses a stored path outside the data folder, links included", async () => {
    const { id, editId, url } = await edited();
    const outside = mkdtempSync(path.join(os.tmpdir(), "powsy-outside-"));
    try {
      const secret = path.join(outside, "secret.mp4");
      writeFileSync(secret, "not for the page");
      const store = (value: string): void => {
        h.db.prepare("UPDATE edits SET output_path = ? WHERE id = ? AND video_id = ?").run(value, editId, id);
      };
      store(secret);
      await refused(url);
      store(path.relative(h.dataDir, secret));
      await refused(url);
      // A junction on Windows, a symbolic link elsewhere.
      const link = path.join(h.dataDir, "edited", "link");
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(outside, link, "junction");
      store(path.join(link, "secret.mp4"));
      await refused(url);
      store(path.join(h.dataDir, "edited"));
      await refused(url);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("edits in the video responses", () => {
  it("lists each video's newest edit, and the detail holds them without paths", async () => {
    const { id } = await edited();
    const other = await load(2);
    const first = editsForVideo(h.db, id, 1)[0];
    await runBatch([id]);

    const list = ListSchema.parse((await get("/api/videos")).json());
    expect(list.videos.find((v) => v.id === id)?.edit).toEqual({ attempt: 2, mode: "edit", state: "passed", outcome: "passed" });
    expect(list.videos.find((v) => v.id === other)?.edit).toBeNull();

    const res = await get(`/api/videos/${id}`);
    const detail = DetailSchema.parse(res.json());
    expect(detail.video.edit).toEqual({ attempt: 2, mode: "edit", state: "passed", outcome: "passed" });
    const edits = z.array(z.strictObject(VideoEditSchema.shape)).parse(detail.edits);
    expect(edits.map((e) => e.attempt)).toEqual([2, 1]);
    expect(edits[1]).toMatchObject({ id: first?.id, batchId: first?.batchId, hasClip: true, width: 1080, height: 1920, sourceDurationMs: 12_500, durationMs: 12_500, sizeBytes: 4, cutCount: 0, captionsBurned: false, notes: [], error: null, review: { outcome: "passed" } });
    expect(JSON.stringify(detail.edits)).not.toContain("edited");
  });

  it("sends at most 20 edits", async () => {
    const { id, editId } = await edited();
    const copy = h.db.prepare(
      `INSERT INTO edits (id, video_id, batch_id, attempt, plan_json, output_path, status, created_at, updated_at)
       SELECT ?, video_id, batch_id, ?, plan_json, output_path, status, created_at, updated_at FROM edits WHERE id = ?`,
    );
    for (let attempt = 2; attempt <= 25; attempt++) copy.run(`copy-${attempt}`, attempt, editId);
    const detail = DetailSchema.parse((await get(`/api/videos/${id}`)).json());
    expect(detail.edits).toHaveLength(20);
    expect(detail.video.edit).toMatchObject({ attempt: 25 });
  });

  it("asks the database the same number of times however many videos there are", async () => {
    await edited();
    const prepare = vi.spyOn(h.db, "prepare");
    await get("/api/videos");
    const one = prepare.mock.calls.length;
    prepare.mockRestore();

    await runBatch([await load(2), await load(3), await load(4)]);
    const again = vi.spyOn(h.db, "prepare");
    const list = ListSchema.parse((await get("/api/videos")).json());
    expect(list.videos.filter((v) => v.edit !== null)).toHaveLength(4);
    expect(again.mock.calls.length).toBe(one);
  });

  it("answers an upload with no edit", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/videos?name=new.mp4",
      headers: { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: "t-123", "content-type": "application/octet-stream" },
      payload: Buffer.from("fresh"),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ originalName: "new.mp4", edit: null });
  });
});
