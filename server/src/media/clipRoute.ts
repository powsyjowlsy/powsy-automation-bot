import { open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "../db/database.js";
import { getEdit } from "./edits.js";
import { PathEscapeError, resolveInside } from "./paths.js";

/*
 * Sends an edited clip to the page's player, whole or one byte range at a time. The
 * path comes from the database and is still checked: only files that really are
 * inside the data folder, after following links, are ever read.
 */

export type ByteRange =
  | { readonly kind: "whole" }
  | { readonly kind: "part"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

/** One range (`a-b`, `a-`, `-n`). Several ranges, or a header that makes no sense, mean the whole file. */
export function parseRange(header: string | undefined, size: number): ByteRange {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  const [first = "", last = ""] = match?.slice(1) ?? [];
  if (first === "" && last === "") return { kind: "whole" };

  if (first === "") {
    const length = Math.min(Number(last), size);
    return length === 0 ? { kind: "unsatisfiable" } : { kind: "part", start: size - length, end: size - 1 };
  }
  const start = Number(first);
  const end = last === "" ? Infinity : Number(last);
  if (end < start) return { kind: "whole" };
  return start >= size ? { kind: "unsatisfiable" } : { kind: "part", start, end: Math.min(end, size - 1) };
}

const isMissing = (err: unknown): boolean => err instanceof Error && "code" in err && (err.code === "ENOENT" || err.code === "ENOTDIR");

/** An open handle on the file, or null when there is no such file inside the data folder. The caller closes it. */
async function openInside(dataDir: string, stored: string): Promise<{ handle: FileHandle; size: number } | null> {
  let handle: FileHandle;
  try {
    const base = await realpath(dataDir);
    handle = await open(resolveInside(base, await realpath(path.resolve(dataDir, stored))), "r");
  } catch (err) {
    if (err instanceof PathEscapeError || isMissing(err)) return null;
    throw err;
  }
  try {
    const info = await handle.stat();
    if (info.isFile()) return { handle, size: info.size };
  } catch (err) {
    await handle.close();
    throw err;
  }
  await handle.close();
  return null;
}

export async function sendClip(
  { db, dataDir }: { readonly db: Db; readonly dataDir: string },
  ids: { readonly videoId: string; readonly editId: string } | null,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const stored = ids === null ? null : (getEdit(db, ids.videoId, ids.editId)?.outputPath ?? null);
  const file = stored === null ? null : await openInside(dataDir, stored);
  if (file === null) return reply.code(404).send({ error: "No such clip." });

  const { handle, size } = file;
  // Ranges are only defined for GET.
  const range = req.method === "GET" ? parseRange(req.headers.range, size) : { kind: "whole" as const };
  reply.header("Accept-Ranges", "bytes").header("Cache-Control", "private, no-cache");
  if (range.kind === "unsatisfiable") {
    await handle.close();
    return reply.code(416).header("Content-Range", `bytes */${size}`).send();
  }

  const part = range.kind === "part" ? range : null;
  reply.type("video/mp4").header("Content-Length", part === null ? size : part.end - part.start + 1);
  if (part !== null) reply.code(206).header("Content-Range", `bytes ${part.start}-${part.end}/${size}`);
  if (req.method === "HEAD") {
    await handle.close();
    return reply.send(Readable.from([]));
  }
  // The stream closes the handle when it ends or the browser stops listening.
  return reply.send(handle.createReadStream(part === null ? {} : { start: part.start, end: part.end }));
}
