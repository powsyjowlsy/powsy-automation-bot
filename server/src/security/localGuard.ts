import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export const TOKEN_HEADER = "x-powsy-token";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface GuardOptions {
  readonly port: number;
  readonly token: string;
}

/**
 * Keeps the local server from being driven by other websites open in the same browser:
 * - Host must be this loopback address (blocks DNS-rebinding).
 * - State-changing requests need a same-origin Origin header and the per-launch token.
 * Without CORS headers, other origins cannot read the token from /api/session.
 */
export function registerLocalGuard(app: FastifyInstance, opts: GuardOptions): void {
  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${opts.port}`, `http://localhost:${opts.port}`]);

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const host = req.headers.host ?? "";
    if (!allowedHosts.has(host.toLowerCase())) {
      return reply.code(421).send({ error: "This server only answers on its local address." });
    }

    const site = req.headers["sec-fetch-site"];
    if (req.url.startsWith("/api/session") && site !== undefined && site !== "same-origin" && site !== "none") {
      return reply.code(403).send({ error: "Forbidden." });
    }

    if (SAFE_METHODS.has(req.method)) return;

    const origin = req.headers.origin;
    if (origin === undefined || !allowedOrigins.has(origin.toLowerCase())) {
      return reply.code(403).send({ error: "Requests must come from the Powsy page." });
    }
    const token = req.headers[TOKEN_HEADER];
    if (typeof token !== "string" || !tokensMatch(token, opts.token)) {
      return reply.code(403).send({ error: "Missing or wrong session token. Reload the page." });
    }
  });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
    );
    return payload;
  });
}
