import type { FastifyReply, FastifyRequest } from "fastify";
import { eventsAfter, latestLogId, logSignal } from "../db/botLog.js";
import type { Db } from "../db/database.js";

/*
 * Live Bot log as Server-Sent Events. The database is the source of truth: each
 * flush sends every line after the last id this client got, so a reconnect with
 * Last-Event-ID (sent by EventSource on its own) resumes without gaps or repeats.
 * New lines are pushed at once through logSignal; a slow poll catches anything
 * written by another path, and a comment line every 15 s keeps proxies from closing it.
 */

export interface StreamOptions {
  readonly pollMs?: number;
  readonly heartbeatMs?: number;
  /** Lines replayed to a fresh client that sends no Last-Event-ID. */
  readonly replay?: number;
}

function startId(db: Db, req: FastifyRequest, replay: number): number {
  const header = req.headers["last-event-id"];
  const query = (req.query as { after?: unknown } | undefined)?.after;
  const raw = typeof header === "string" ? header : typeof query === "string" ? query : undefined;
  if (raw !== undefined && /^\d{1,15}$/.test(raw.trim())) return Number(raw.trim());
  return Math.max(0, latestLogId(db) - replay);
}

export function streamLog(db: Db, req: FastifyRequest, reply: FastifyReply, opts: StreamOptions = {}): void {
  let lastId = startId(db, req, opts.replay ?? 100);
  const raw = reply.raw;
  reply.hijack();
  raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Content-Type-Options": "nosniff",
    "X-Accel-Buffering": "no",
  });
  raw.write("retry: 3000\n\n");

  let closed = false;
  let pending = false;

  // A function, not a property read, so each check sees the socket's current state.
  const backedUp = (): boolean => raw.writableNeedDrain;
  const flush = (): void => {
    pending = false;
    if (closed || backedUp()) return;
    try {
      for (;;) {
        const batch = eventsAfter(db, lastId, 200);
        for (const e of batch) {
          raw.write(`id: ${e.id}\nevent: log\ndata: ${JSON.stringify(e)}\n\n`);
          lastId = e.id;
        }
        if (batch.length < 200 || backedUp()) break;
      }
    } catch {
      // The database closed under us (shutdown). End this stream; the client reconnects.
      cleanup();
      raw.destroy();
    }
  };
  const schedule = (): void => {
    if (pending || closed) return;
    pending = true;
    setImmediate(flush);
  };

  const poll = setInterval(schedule, opts.pollMs ?? 2000);
  // Cleared by cleanup, so it never writes after the client has gone.
  const heartbeat = setInterval(() => {
    raw.write(": ping\n\n");
  }, opts.heartbeatMs ?? 15_000);
  logSignal.on("appended", schedule);
  raw.on("drain", schedule);

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(poll);
    clearInterval(heartbeat);
    logSignal.off("appended", schedule);
    raw.off("drain", schedule);
  };
  raw.on("close", cleanup);
  raw.on("error", cleanup);
  flush();
}
