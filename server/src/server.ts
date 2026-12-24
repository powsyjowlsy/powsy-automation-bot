import { existsSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { BOT_IDS, BOT_REGISTRY, BotIdSchema, CaptionPreviewRequestSchema, EngineIdSchema, FontIdSchema, RunBatchRequestSchema, ToolIdSchema, VideoEditSummarySchema, VideoNoteSchema, type ConnectionsReport, type EngineId, type ToolsReport } from "@powsy/shared";
import { z } from "zod";
import { appendLog, recentLogs } from "./db/botLog.js";
import type { Db } from "./db/database.js";
import type { CaptionPreviews } from "./editing/preview.js";
import type { Connections } from "./engines/connections.js";
import type { EngineMonitor } from "./engines/detect.js";
import type { InstallTools } from "./engines/installTools.js";
import { streamLog, type StreamOptions } from "./events/sse.js";
import { fontEntry } from "./fonts/catalog.js";
import type { FontStore } from "./fonts/store.js";
import { sendClip } from "./media/clipRoute.js";
import { editSummaries, editsForVideo, toVideoEdit } from "./media/edits.js";
import { ingestUpload } from "./media/upload.js";
import type { Runner } from "./media/probe.js";
import { captionsFor, getTranscript, getVideo, listVideos, setVideoNote } from "./media/videos.js";
import { listBatches } from "./pipeline/batches.js";
import type { Pipeline } from "./pipeline/orchestrator.js";
import { postsForVideos } from "./pipeline/posts.js";
import { RequestError } from "./requestError.js";
import { registerLocalGuard } from "./security/localGuard.js";
import { loadAppSettings, saveAppSettings } from "./settings/appSettings.js";
import { loadBotSettings, saveBotSettings } from "./settings/botSettings.js";

export const APP_NAME = "Powsy Automation Bot";

export interface ServerDeps {
  readonly port: number;
  readonly db: Db;
  readonly token: string;
  readonly engines: EngineMonitor;
  /** Built UI folder. Skipped when it doesn't exist (e.g. tests, `npm run dev`). */
  readonly clientDistDir: string | null;
  readonly dataDir: string;
  readonly maxUploadBytes: number;
  readonly run: Runner;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly now: () => Date;
  readonly pipeline: Pipeline;
  /** Tells the worker there is new work. */
  readonly kickWorker: () => void;
  /** Signing in and out of Claude and Gemini. */
  readonly connections: Connections;
  /** Installing the programs the app needs. */
  readonly installTools: InstallTools;
  readonly fonts: FontStore;
  readonly previews: CaptionPreviews;
  readonly sse?: StreamOptions;
}

/**
 * Re-running the checks is a POST, so it needs the session token: a deep check sends
 * Antigravity one test prompt, and other websites must not be able to spend that quota.
 */
const EngineCheckSchema = z.strictObject({ deep: z.boolean().optional() });
/** Nothing from the page reaches a sign-in or an install, so a body with anything in it is refused. */
const NoBodySchema = z.strictObject({});
const EngineParamsSchema = z.object({ engine: EngineIdSchema });
const ToolParamsSchema = z.object({ tool: ToolIdSchema });
const BotParamsSchema = z.object({ id: BotIdSchema });
const FontParamsSchema = z.object({ id: FontIdSchema });
const IdParamsSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) });
const ClipParamsSchema = z.object({ id: IdParamsSchema.shape.id, editId: IdParamsSchema.shape.id });
/** How many of a video's edits its detail lists. */
const EDITS_SHOWN = 20;
const LogQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });
const UploadQuerySchema = z.object({ name: z.string().min(1).max(1024) });

function issuesOf(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  // forceCloseConnections: open Bot log streams must not keep the app from shutting down.
  const app = Fastify({ logger: { level: "warn" }, bodyLimit: 1024 * 1024, forceCloseConnections: true });
  registerLocalGuard(app, { port: deps.port, token: deps.token });

  // Video uploads stream straight to disk; Fastify must not buffer them.
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => {
    done(null, payload);
  });

  app.setErrorHandler((err, _req, reply: FastifyReply) => {
    if (err instanceof RequestError) {
      // The page gets the plain words; what the system said goes to the console.
      if (err.status >= 500) app.log.error(err);
      return reply.code(err.status).send({ error: err.message });
    }
    const status = typeof (err as { statusCode?: unknown }).statusCode === "number" ? (err as { statusCode: number }).statusCode : 500;
    if (status < 500) return reply.code(status).send({ error: err instanceof Error ? err.message : "Bad request." });
    app.log.error(err);
    return reply.code(500).send({ error: "Something went wrong on the server. See the Bot log." });
  });

  app.get("/api/session", (_req, reply) => reply.send({ app: APP_NAME, token: deps.token }));

  /** The last report. Runs the quick check (no test prompt) only when there is none yet. */
  app.get("/api/engines", async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    if ("refresh" in query || "deep" in query) return reply.code(400).send({ error: "Run the checks with POST /api/engines/check." });
    return deps.engines.latest() ?? deps.engines.run({ deep: false });
  });

  app.post("/api/engines/check", async (req, reply) => {
    const body = EngineCheckSchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "The request is not valid.", issues: issuesOf(body.error) });
    return deps.engines.run({ deep: body.data.deep === true });
  });

  /* ---------- Signing in and out ---------- */

  /** The last known state. A GET never starts a program. */
  app.get("/api/connections", () => deps.connections.report());

  const withoutBody = async (req: FastifyRequest, reply: FastifyReply, status: 200 | 202, act: () => Promise<ConnectionsReport | ToolsReport>): Promise<FastifyReply> => {
    const body = NoBodySchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "The request is not valid.", issues: issuesOf(body.error) });
    return reply.code(status).send(await act());
  };
  const forEngine = async (req: FastifyRequest, reply: FastifyReply, status: 200 | 202, act: (engine: EngineId) => Promise<ConnectionsReport>): Promise<FastifyReply> => {
    const params = EngineParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such engine." });
    return withoutBody(req, reply, status, () => act(params.data.engine));
  };

  app.post("/api/connections/refresh", (req, reply) => withoutBody(req, reply, 200, () => deps.connections.refresh()));
  app.post("/api/connections/:engine/sign-in", (req, reply) => forEngine(req, reply, 202, (engine) => deps.connections.signIn(engine)));
  app.post("/api/connections/:engine/cancel", (req, reply) => forEngine(req, reply, 200, (engine) => deps.connections.cancel(engine)));
  app.post("/api/connections/:engine/disconnect", (req, reply) => forEngine(req, reply, 202, (engine) => deps.connections.disconnect(engine)));
  app.post("/api/connections/:engine/switch", (req, reply) => forEngine(req, reply, 202, (engine) => deps.connections.switchAccount(engine)));
  /** "Resume" after a pause. */
  app.post("/api/hold/release", (req, reply) => withoutBody(req, reply, 200, () => deps.connections.resume()));

  /* ---------- Installing tools ---------- */

  /** Starts no program either. */
  app.get("/api/tools", () => deps.installTools.report());

  app.post("/api/tools/:tool/install", async (req, reply) => {
    const params = ToolParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such tool." });
    return withoutBody(req, reply, 202, () => deps.installTools.install(params.data.tool));
  });

  /* ---------- Bots and app settings ---------- */

  app.get("/api/bots", () => ({
    bots: BOT_IDS.map((id) => {
      const bot = BOT_REGISTRY[id];
      const settings = loadBotSettings(deps.db, id);
      return {
        id,
        name: bot.name,
        summary: bot.summary,
        usesEngine: bot.usesEngine,
        source: settings.source,
        savedWasInvalid: settings.savedWasInvalid,
      };
    }),
  }));

  app.get("/api/bots/:id/settings", async (req, reply) => {
    const params = BotParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such bot." });
    return loadBotSettings(deps.db, params.data.id);
  });

  app.put("/api/bots/:id/settings", async (req, reply) => {
    const params = BotParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such bot." });
    const id = params.data.id;
    const result = saveBotSettings(deps.db, id, req.body);
    if (!result.ok) return reply.code(400).send({ error: "Some settings are not valid.", issues: result.issues });
    appendLog(deps.db, { bot: id, level: "info", message: `${BOT_REGISTRY[id].name} settings saved.` });
    return result.settings;
  });

  app.get("/api/app-settings", () => loadAppSettings(deps.db));

  app.put("/api/app-settings", async (req, reply) => {
    const result = saveAppSettings(deps.db, req.body, deps.now());
    if (!result.ok) return reply.code(400).send({ error: "Some settings are not valid.", issues: result.issues });
    appendLog(deps.db, { bot: "system", level: "info", message: `Affiliate mode is ${result.settings.affiliateMode ? "on" : "off"}.` });
    return result.settings;
  });

  /* ---------- Caption fonts and preview ---------- */

  app.addHook("preClose", async () => {
    await Promise.all([deps.fonts.stop(), deps.previews.stop()]);
  });

  app.get("/api/fonts", () => deps.fonts.list());

  const forFont = async (req: FastifyRequest, reply: FastifyReply, act: (id: string) => void | Promise<void>): Promise<FastifyReply> => {
    const params = FontParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such font." });
    const body = NoBodySchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "The request is not valid.", issues: issuesOf(body.error) });
    await act(params.data.id);
    return reply.send(await deps.fonts.list());
  };
  const fontLog = (level: "info" | "warn", message: string): void => {
    appendLog(deps.db, { bot: "editor", level, message });
  };

  /** The page sends only the font's id. Where the file comes from is fixed in the app. */
  app.post("/api/fonts/:id/download", (req, reply) =>
    forFont(req, reply, async (id) => {
      try {
        if (await deps.fonts.download(id)) fontLog("info", `Caption font ${fontEntry(id)?.name ?? id} downloaded.`);
      } catch (error) {
        if (error instanceof RequestError && error.status >= 500) fontLog("warn", error.message);
        throw error;
      }
    }),
  );

  app.post("/api/fonts/:id/remove", (req, reply) =>
    forFont(req, reply, (id) => {
      if (loadBotSettings(deps.db, "editor").params.burnCaptions.font === id) {
        throw new RequestError(409, "The saved Editor settings use this font. Pick another one and save first.");
      }
      if (deps.fonts.remove(id)) fontLog("info", `Caption font ${fontEntry(id)?.name ?? id} removed.`);
    }),
  );

  /** A short made-up clip, drawn by the same code as the captions in finished clips. */
  app.post("/api/captions/preview", async (req, reply) => {
    const body = CaptionPreviewRequestSchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "The request is not valid.", issues: issuesOf(body.error) });
    const left = new AbortController();
    reply.raw.once("close", () => {
      left.abort();
    });
    const clip = await deps.previews.make(body.data, left.signal);
    return reply.type("video/mp4").header("Cache-Control", "no-store").send(clip);
  });

  /* ---------- Videos ---------- */

  app.post("/api/videos", async (req, reply) => {
    const query = UploadQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "Add the file name as ?name=." });
    if (!(req.body instanceof Readable)) {
      return reply.code(415).send({ error: "Send the video as the request body with Content-Type application/octet-stream." });
    }
    const result = await ingestUpload(
      {
        db: deps.db,
        dataDir: deps.dataDir,
        loader: loadBotSettings(deps.db, "loader").params,
        run: deps.run,
        findExecutable: deps.findExecutable,
        now: deps.now,
        maxBytes: deps.maxUploadBytes,
      },
      query.data.name,
      req.body,
    );
    if (!result.ok) {
      if (result.status !== 409) reply.header("Connection", "close");
      return reply.code(result.status).send({ error: result.error, ...(result.videoId ? { videoId: result.videoId } : {}) });
    }
    appendLog(deps.db, { bot: "loader", level: "info", kind: "queued", message: `${result.video.originalName} loaded.`, videoId: result.video.id });
    return reply.code(201).send({ ...result.video, edit: null });
  });

  app.get("/api/videos", () => {
    const edits = editSummaries(deps.db);
    return { videos: listVideos(deps.db).map((v) => ({ ...v, edit: edits.get(v.id) ?? null })) };
  });

  app.get("/api/videos/:id", async (req, reply) => {
    const params = IdParamsSchema.safeParse(req.params);
    const video = params.success ? getVideo(deps.db, params.data.id) : null;
    if (video === null) return reply.code(404).send({ error: "No such video." });
    const edits = editsForVideo(deps.db, video.id, EDITS_SHOWN).map(toVideoEdit);
    const newest = edits[0];
    return {
      video: { ...video, edit: newest === undefined ? null : VideoEditSummarySchema.parse(newest) },
      edits,
      transcript: getTranscript(deps.db, video.id),
      captions: captionsFor(deps.db, video.id),
      posts: postsForVideos(deps.db, [video.id]),
    };
  });

  app.get("/api/videos/:id/edits/:editId/clip", async (req, reply) => {
    const params = ClipParamsSchema.safeParse(req.params);
    return sendClip(deps, params.success ? { videoId: params.data.id, editId: params.data.editId } : null, req, reply);
  });

  app.put("/api/videos/:id/note", async (req, reply) => {
    const params = IdParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such video." });
    const body = VideoNoteSchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "The note is not valid.", issues: issuesOf(body.error) });
    const note = body.data.note === null || body.data.note.length === 0 ? null : body.data.note;
    if (!setVideoNote(deps.db, params.data.id, note, deps.now())) return reply.code(404).send({ error: "No such video." });
    return { note };
  });

  /* ---------- Batches ---------- */

  /** "Run everything". */
  app.post("/api/batches", async (req, reply) => {
    const body = RunBatchRequestSchema.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "The request is not valid.", issues: issuesOf(body.error) });
    const batch = await deps.pipeline.startBatch(body.data.videoIds);
    deps.kickWorker();
    return reply.code(201).send(batch);
  });

  app.get("/api/batches", () => ({ batches: listBatches(deps.db) }));

  app.get("/api/batches/:id", async (req, reply) => {
    const params = IdParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such batch." });
    return deps.pipeline.mustGetBatch(params.data.id);
  });

  app.post("/api/batches/:id/continue", async (req, reply) => {
    const params = IdParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such batch." });
    const batch = deps.pipeline.continueBatch(params.data.id);
    deps.kickWorker();
    return batch;
  });

  app.get("/api/batches/:id/handoff", async (req, reply) => {
    const params = IdParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such batch." });
    return deps.pipeline.handoff(params.data.id);
  });

  app.post("/api/batches/:id/handed", async (req, reply) => {
    const params = IdParamsSchema.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "No such batch." });
    return { handed: deps.pipeline.markHanded(params.data.id) };
  });

  /* ---------- Bot log ---------- */

  app.get("/api/log", async (req, reply) => {
    const query = LogQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "limit must be 1 to 500." });
    return { entries: recentLogs(deps.db, query.data.limit) };
  });

  app.get("/api/log/stream", (req, reply) => {
    streamLog(deps.db, req, reply, deps.sse);
  });

  const clientDir = deps.clientDistDir;
  if (clientDir !== null && existsSync(path.join(clientDir, "index.html"))) {
    await app.register(fastifyStatic, { root: clientDir, index: ["index.html"] });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "Not found." });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found." }));
  }

  return app;
}
