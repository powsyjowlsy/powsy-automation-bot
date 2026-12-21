import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StatusReport } from "../src/checks/startup.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { runMigrations } from "../src/db/migrations.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "test-token-123";

const report: StatusReport = { checkedAt: "2026-12-21T00:00:00.000Z", ready: true, checks: [] };

let db: Db;
let app: FastifyInstance;
let runs = 0;

beforeEach(async () => {
  db = openDatabase(":memory:");
  runMigrations(db);
  runs = 0;
  app = await buildServer({
    port: PORT,
    db,
    token: TOKEN,
    webDistDir: null,
    checks: {
      latest: () => report,
      run: () => {
        runs += 1;
        return Promise.resolve(report);
      },
    },
  });
  app.post("/api/test-write", (_req, reply) => reply.send({ ok: true }));
  await app.ready();
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe("local guard", () => {
  it("rejects a foreign Host header (DNS rebinding)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status", headers: { host: `evil.example:${PORT}` } });
    expect(res.statusCode).toBe(421);
  });

  it("serves status on the loopback host with security headers", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status", headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(report);
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("re-runs checks only on refresh=1 and rejects other values", async () => {
    await app.inject({ method: "GET", url: "/api/status?refresh=1", headers: { host: HOST } });
    expect(runs).toBe(1);
    const bad = await app.inject({ method: "GET", url: "/api/status?refresh=yes", headers: { host: HOST } });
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
