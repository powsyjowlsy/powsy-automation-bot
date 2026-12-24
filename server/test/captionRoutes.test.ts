import { request as httpRequest } from "node:http";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CaptionPreviewRequestSchema, DEFAULT_EDITOR, FontListSchema, type CaptionPreviewRequest } from "@powsy/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recentLogs } from "../src/db/botLog.js";
import { CaptionPreviews, previewSize } from "../src/editing/preview.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";
import { saveBotSettings } from "../src/settings/botSettings.js";
import { captionParts, connectionsFor, createHarness, installToolsFor, result, type Harness } from "./harness.js";

const HOST = "127.0.0.1:4317";
const headers = { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: "t-123" };
const { stylePreset, size, position, font, animation } = DEFAULT_EDITOR.burnCaptions;
const request: CaptionPreviewRequest = { look: { stylePreset, size, position, font, animation }, resolution: { width: 1080, height: 1920 } };

let h: Harness;
let app: FastifyInstance;
let asked: string[];
let ass: string[];
const previewRuns = () => h.calls.filter((c) => c.args.includes("preview.mp4"));

beforeEach(async () => {
  h = createHarness();
  asked = [];
  ass = [];
  h.ffmpeg = (call) => {
    if (!call.args.includes("preview.mp4") || call.cwd === undefined) return null;
    ass.push(readFileSync(path.join(call.cwd, "captions.ass"), "utf8"));
    writeFileSync(path.join(call.cwd, "preview.mp4"), `clip ${ass.length}`);
    return result();
  };
  app = await serve();
  await app.ready();
});

function serve(previews?: CaptionPreviews): Promise<FastifyInstance> {
  return buildServer({
    port: 4317,
    db: h.db,
    token: "t-123",
    clientDistDir: null,
    engines: h.engines,
    dataDir: h.dataDir,
    maxUploadBytes: 1024,
    run: h.run,
    findExecutable: h.findExecutable,
    now: () => h.clock,
    pipeline: h.pipeline,
    kickWorker: () => undefined,
    connections: connectionsFor(h),
    installTools: installToolsFor(h),
    ...captionParts(h, (url) => {
      asked.push(url);
      return Promise.resolve(new Response("not a font"));
    }),
    ...(previews === undefined ? {} : { previews }),
  });
}

afterEach(async () => {
  await app.close();
  h.cleanup();
});

const post = (url: string, payload: object = {}, own: Record<string, string> = headers) => app.inject({ method: "POST", url, headers: own, payload });
const leftovers = (): string[] => readdirSync(h.dataDir).filter((f) => f.startsWith("powsy-preview-"));

describe("font routes", () => {
  it("lists the fonts", async () => {
    const res = await app.inject({ method: "GET", url: "/api/fonts", headers: { host: HOST } });
    expect(FontListSchema.parse(res.json()).fonts[0]).toEqual({ id: "montserrat", name: "Montserrat", sizeBytes: 454_864, builtIn: true, installed: true });
  });

  it("goes online only for a font in the list, from the app's own page, and takes nothing but the id", async () => {
    const noToken = { host: HOST, origin: `http://${HOST}` };
    for (const action of ["download", "remove"]) expect((await post(`/api/fonts/lato/${action}`, {}, noToken)).statusCode).toBe(403);
    expect((await post("/api/captions/preview", request, noToken)).statusCode).toBe(403);
    expect((await post("/api/fonts/lato/download", { url: "https://example.com/x.ttf" })).statusCode).toBe(400);
    for (const id of ["comic", "..%2F..%2Fsecret", "https:%2F%2Fexample.com"]) expect((await post(`/api/fonts/${id}/download`)).statusCode).toBe(404);
    expect(asked).toEqual([]);

    const res = await post("/api/fonts/lato/download");
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: expect.stringContaining("thrown away") as string });
    expect(asked).toHaveLength(1);
    expect(recentLogs(h.db, 1)[0]).toMatchObject({ bot: "editor", level: "warn" });
  });

  it("keeps the font the saved settings use, and removes one they don't", async () => {
    saveBotSettings(h.db, "editor", { ...DEFAULT_EDITOR, burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, font: "lato" } });
    const kept = await post("/api/fonts/lato/remove");
    expect(kept.statusCode).toBe(409);
    expect(kept.json()).toMatchObject({ error: expect.stringContaining("saved Editor settings use this font") as string });
    expect((await post("/api/fonts/inter/remove")).statusCode).toBe(409);
    expect((await post("/api/fonts/kanit/remove")).statusCode).toBe(200);
  });
});

describe("the caption preview", () => {
  it("answers with a clip drawn from the same caption file as a finished one, and makes each look once", async () => {
    const res = await post("/api/captions/preview", request);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("video/mp4");
    expect(res.body).toBe("clip 1");
    expect(ass[0]).toContain("PlayResX: 1080\nPlayResY: 1920");
    expect(ass[0]).toContain("₱199");
    expect(leftovers()).toEqual([]);
    expect((await post("/api/captions/preview", request)).body).toBe("clip 1");
    expect((await post("/api/captions/preview", { ...request, look: { ...request.look, animation: "slide" } })).body).toBe("clip 2");
    expect(ass[1]).toContain("\\move(");
  });

  it("refuses anything that is not a look, and says why there is no preview", async () => {
    expect((await post("/api/captions/preview", { ...request, look: { ...request.look, font: "../x" } })).statusCode).toBe(400);
    expect((await post("/api/captions/preview", { ...request, text: "hi" })).statusCode).toBe(400);
    h.ffmpeg = () => result({ exitCode: 1, stderr: "broken" });
    const broken = await post("/api/captions/preview", request);
    expect(broken.statusCode).toBe(503);
    expect(broken.json()).toMatchObject({ error: expect.stringContaining("broken") as string });
    expect(leftovers()).toEqual([]);
    h.missing.add("ffmpeg");
    expect((await post("/api/captions/preview", request)).json()).toMatchObject({ error: expect.stringContaining("FFmpeg was not found") as string });
    expect(previewRuns().length).toBeLessThan(2);
  });

  it("gives up on the one before when a newer look is asked for, and when the page is gone", async () => {
    const started: AbortSignal[] = [];
    const { fonts } = captionParts(h);
    const previews = new CaptionPreviews({
      fonts,
      findExecutable: h.findExecutable,
      tempDir: h.dataDir,
      run: (command, options) => {
        const { signal } = options;
        if (!options.args.includes("preview.mp4") || signal === undefined) return h.run(command, options);
        started.push(signal);
        return new Promise((done) => {
          signal.addEventListener("abort", () => {
            done(result({ exitCode: null, aborted: true }));
          });
        });
      },
    });
    const page = new AbortController();
    const first = expect(previews.make(request, page.signal)).rejects.toMatchObject({ status: 409 });
    await expect.poll(() => started.length).toBe(1);
    const second = expect(previews.make({ ...request, look: { ...request.look, size: "large" } }, page.signal)).rejects.toMatchObject({ status: 409 });
    await first;
    await expect.poll(() => started.length).toBe(2);
    expect(started[1]?.aborted).toBe(false);
    page.abort();
    await second;
    expect(leftovers()).toEqual([]);
  });

  it("ends the work when the page hangs up, and when the app closes", async () => {
    const started: AbortSignal[] = [];
    const real = h.run;
    const slow = new CaptionPreviews({
      fonts: captionParts(h).fonts,
      findExecutable: h.findExecutable,
      tempDir: h.dataDir,
      run: (command, options) => {
        const { signal } = options;
        if (!options.args.includes("preview.mp4") || signal === undefined) return real(command, options);
        started.push(signal);
        return new Promise((done) => {
          signal.addEventListener("abort", () => {
            // A program takes a moment to end.
            setTimeout(() => {
              done(result({ exitCode: null, aborted: true }));
            }, 30);
          });
        });
      },
    });
    const server = await serve(slow);
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const page = new AbortController();
    const ask = (size: "small" | "large"): Promise<unknown> =>
      new Promise((done) => {
        const req = httpRequest(`${address}/api/captions/preview`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, signal: page.signal });
        req.on("error", done).on("response", done);
        req.end(JSON.stringify({ ...request, look: { ...request.look, size } }));
      });
    const first = ask("small");
    await expect.poll(() => started.length).toBe(1);
    page.abort();
    await first;
    await expect.poll(() => started[0]?.aborted).toBe(true);
    await expect.poll(leftovers).toEqual([]);

    const older = expect(slow.make(request, new AbortController().signal)).rejects.toMatchObject({ status: 409 });
    await expect.poll(() => started.length).toBe(2);
    const newer = expect(slow.make({ ...request, look: { ...request.look, size: "large" } }, new AbortController().signal)).rejects.toMatchObject({ status: 409 });
    await expect.poll(() => started.length).toBe(3);
    await server.close();
    expect(leftovers()).toEqual([]);
    await Promise.all([older, newer]);
  });

  it("is small, even and the shape of the finished clip", () => {
    expect(previewSize({ width: 1080, height: 1920 })).toEqual({ width: 406, height: 720 });
    expect(previewSize({ width: 1920, height: 1080 })).toEqual({ width: 720, height: 406 });
    expect(previewSize({ width: 320, height: 240 })).toEqual({ width: 320, height: 240 });
    expect(CaptionPreviewRequestSchema.safeParse(request).success).toBe(true);
  });
});
