import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_RVS, type EngineReport } from "@powsy/shared";
import type { Db } from "../src/db/database.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";
import { captionParts, connectionsFor, createHarness, installToolsFor, type Harness } from "./harness.js";

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "test-token-123";

const report: EngineReport = {
  checkedAt: "2026-12-21T00:00:00.000Z",
  ready: true,
  engines: { "claude-cli": true, "antigravity-cli": false },
  transcription: false,
  checks: [],
};

let db: Db;
let app: FastifyInstance;
let runs: boolean[] = [];
let h: Harness;

beforeEach(async () => {
  h = createHarness();
  db = h.db;
  runs = [];
  app = await buildServer({
    port: PORT,
    db,
    token: TOKEN,
    clientDistDir: null,
    engines: {
      latest: () => report,
      run: ({ deep }) => {
        runs.push(deep);
        return Promise.resolve(report);
      },
    },
    dataDir: h.dataDir,
    maxUploadBytes: 1024 * 1024,
    run: h.run,
    findExecutable: h.findExecutable,
    now: () => h.clock,
    pipeline: h.pipeline,
    kickWorker: () => undefined,
    ...captionParts(h),
    connections: connectionsFor(h),
    installTools: installToolsFor(h),
  });
  app.post("/api/test-write", (_req, reply) => reply.send({ ok: true }));
  await app.ready();
});

afterEach(async () => {
  await app.close();
  h.cleanup();
});

describe("local guard", () => {
  it("rejects a foreign Host header (DNS rebinding)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/engines", headers: { host: `evil.example:${PORT}` } });
    expect(res.statusCode).toBe(421);
  });

  it("serves status on the loopback host with security headers", async () => {
    const res = await app.inject({ method: "GET", url: "/api/engines", headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(report);
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("re-runs checks only on a POST with the token, so other sites can't spend quota", async () => {
    const write = { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN, "content-type": "application/json" };
    for (const url of ["/api/engines?refresh=1", "/api/engines?deep=1"]) {
      expect((await app.inject({ method: "GET", url, headers: { host: HOST } })).statusCode).toBe(400);
    }
    const crossSite = await app.inject({ method: "POST", url: "/api/engines/check", headers: { host: HOST, origin: "https://evil.example", "content-type": "application/json" }, payload: { deep: true } });
    expect(crossSite.statusCode).toBe(403);
    expect(runs).toEqual([]);
    expect((await app.inject({ method: "POST", url: "/api/engines/check", headers: write, payload: {} })).json()).toEqual(report);
    await app.inject({ method: "POST", url: "/api/engines/check", headers: write, payload: { deep: true } });
    expect(runs).toEqual([false, true]);
    const bad = await app.inject({ method: "POST", url: "/api/engines/check", headers: write, payload: { deep: "yes" } });
    expect(bad.statusCode).toBe(400);
  });

  it("refuses the session token to cross-site requests", async () => {
    const res = await app.inject({ method: "GET", url: "/api/session", headers: { host: HOST, "sec-fetch-site": "cross-site" } });
    expect(res.statusCode).toBe(403);
    const ok = await app.inject({ method: "GET", url: "/api/session", headers: { host: HOST, "sec-fetch-site": "same-origin" } });
    expect(ok.json()).toMatchObject({ token: TOKEN });
  });

  it("blocks writes without a same-origin Origin or the token", async () => {
    const noOrigin = await app.inject({ method: "POST", url: "/api/test-write", headers: { host: HOST, [TOKEN_HEADER]: TOKEN } });
    expect(noOrigin.statusCode).toBe(403);
    const evilOrigin = await app.inject({
      method: "POST",
      url: "/api/test-write",
      headers: { host: HOST, origin: "https://evil.example", [TOKEN_HEADER]: TOKEN },
    });
    expect(evilOrigin.statusCode).toBe(403);
    const wrongToken = await app.inject({
      method: "POST",
      url: "/api/test-write",
      headers: { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: "nope" },
    });
    expect(wrongToken.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/api/test-write",
      headers: { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("validates the log limit", async () => {
    const bad = await app.inject({ method: "GET", url: "/api/log?limit=0", headers: { host: HOST } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: "GET", url: "/api/log?limit=5", headers: { host: HOST } });
    expect(ok.json()).toEqual({ entries: [] });
  });
});

describe("bot settings API", () => {
  const write = { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN, "content-type": "application/json" };

  it("lists the 7 bots", async () => {
    const res = await app.inject({ method: "GET", url: "/api/bots", headers: { host: HOST } });
    const body = res.json<{ bots: { id: string; source: string }[] }>();
    expect(body.bots.map((b) => b.id)).toEqual(["loader", "editor", "rvs", "seo", "scheduler", "manager", "posting"]);
    expect(body.bots.every((b) => b.source === "default")).toBe(true);
  });

  it("returns 404 for an unknown bot", async () => {
    const res = await app.inject({ method: "GET", url: "/api/bots/frames/settings", headers: { host: HOST } });
    expect(res.statusCode).toBe(404);
  });

  it("saves valid settings, logs it, and returns field errors for bad ones", async () => {
    const ok = await app.inject({
      method: "PUT",
      url: "/api/bots/rvs/settings",
      headers: write,
      payload: JSON.stringify({ ...DEFAULT_RVS, maxRevisionLoops: 1 }),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ source: "saved", params: { maxRevisionLoops: 1 } });

    const bad = await app.inject({
      method: "PUT",
      url: "/api/bots/rvs/settings",
      headers: write,
      payload: JSON.stringify({ ...DEFAULT_RVS, maxRevisionLoops: 9 }),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ issues: [{ path: "maxRevisionLoops" }] });

    const read = await app.inject({ method: "GET", url: "/api/bots/rvs/settings", headers: { host: HOST } });
    expect(read.json()).toMatchObject({ params: { maxRevisionLoops: 1 } });

    const log = await app.inject({ method: "GET", url: "/api/log?limit=5", headers: { host: HOST } });
    expect(log.json()).toMatchObject({ entries: [{ bot: "rvs", message: "RVS Revise settings saved." }] });
  });

  it("needs the session token to save", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/bots/rvs/settings",
      headers: { ...write, [TOKEN_HEADER]: "nope" },
      payload: JSON.stringify(DEFAULT_RVS),
    });
    expect(res.statusCode).toBe(403);
  });
});
