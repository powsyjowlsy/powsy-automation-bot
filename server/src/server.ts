import { existsSync } from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { BOT_IDS, BOT_REGISTRY, BotIdSchema } from "@powsy/shared";
import { z } from "zod";
import { appendLog, recentLogs } from "./db/botLog.js";
import type { Db } from "./db/database.js";
import type { EngineMonitor } from "./engines/detect.js";
import { registerLocalGuard } from "./security/localGuard.js";
import { loadBotSettings, saveBotSettings } from "./settings/botSettings.js";

export const APP_NAME = "Powsy Automation Bot";

export interface ServerDeps {
  readonly port: number;
  readonly db: Db;
  readonly token: string;
  readonly engines: EngineMonitor;
  /** Built UI folder. Skipped when it doesn't exist (e.g. tests, `npm run dev`). */
  readonly clientDistDir: string | null;
}

/** refresh=1 re-runs the checks; deep=1 also sends Antigravity one test prompt. */
const EnginesQuerySchema = z.object({ refresh: z.enum(["0", "1"]).optional(), deep: z.enum(["0", "1"]).optional() });
const BotParamsSchema = z.object({ id: BotIdSchema });
const LogQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: "warn" }, bodyLimit: 1024 * 1024 });
  registerLocalGuard(app, { port: deps.port, token: deps.token });

  app.get("/api/session", (_req, reply) => reply.send({ app: APP_NAME, token: deps.token }));

  app.get("/api/engines", async (req, reply) => {
    const query = EnginesQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "Bad query." });
    const deep = query.data.deep === "1";
    const latest = deps.engines.latest();
    return query.data.refresh === "1" || deep || latest === null ? deps.engines.run({ deep }) : latest;
  });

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

  app.get("/api/log", async (req, reply) => {
    const query = LogQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "limit must be 1 to 500." });
    return { entries: recentLogs(deps.db, query.data.limit) };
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
