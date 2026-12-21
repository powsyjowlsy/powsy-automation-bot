import { existsSync } from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { StatusReport } from "./checks/startup.js";
import { recentLogs } from "./db/botLog.js";
import type { Db } from "./db/database.js";
import { registerLocalGuard } from "./security/localGuard.js";

export const APP_NAME = "Powsy Automation Bot";

export interface ServerDeps {
  readonly port: number;
  readonly db: Db;
  readonly token: string;
  readonly checks: {
    readonly latest: () => StatusReport | null;
    readonly run: () => Promise<StatusReport>;
  };
  /** Built UI folder. Skipped when it doesn't exist (e.g. tests, `npm run dev`). */
  readonly webDistDir: string | null;
}

const StatusQuerySchema = z.object({ refresh: z.enum(["0", "1"]).optional() });
const LogQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: "warn" }, bodyLimit: 1024 * 1024 });
  registerLocalGuard(app, { port: deps.port, token: deps.token });

  app.get("/api/session", (_req, reply) => reply.send({ app: APP_NAME, token: deps.token }));

  app.get("/api/status", async (req, reply) => {
    const query = StatusQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "Bad query." });
    const latest = deps.checks.latest();
    return query.data.refresh === "1" || latest === null ? deps.checks.run() : latest;
  });

  app.get("/api/log", async (req, reply) => {
    const query = LogQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "limit must be 1 to 500." });
    return { entries: recentLogs(deps.db, query.data.limit) };
  });

  const webDir = deps.webDistDir;
  if (webDir !== null && existsSync(path.join(webDir, "index.html"))) {
    await app.register(fastifyStatic, { root: webDir, index: ["index.html"] });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "Not found." });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found." }));
  }

  return app;
}
