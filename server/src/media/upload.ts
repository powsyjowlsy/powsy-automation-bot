import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LoaderParams } from "@powsy/shared";
import type { Db } from "../db/database.js";
import { cleanUploadName, extensionOf, mediaDirs } from "./paths.js";
import { MediaError, formatMatchesExtension, probeFile, type Runner } from "./probe.js";
import { findVideoBySha, insertVideo, type StoredVideo } from "./videos.js";

export interface UploadDeps {
  readonly db: Db;
  readonly dataDir: string;
  readonly loader: LoaderParams;
  readonly run: Runner;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly now: () => Date;
  /** Largest file accepted, in bytes. */
  readonly maxBytes: number;
  readonly newId?: () => string;
}

export type UploadResult =
  | { readonly ok: true; readonly video: StoredVideo }
  | { readonly ok: false; readonly status: 400 | 409 | 413 | 415 | 500; readonly error: string; readonly videoId?: string };

/** Rejects names and formats before a single byte is written. */
export function checkUploadName(rawName: string, loader: LoaderParams): { ok: true; name: string; ext: string } | { ok: false; status: 400 | 415; error: string } {
  const name = cleanUploadName(rawName);
  if (name === null) return { ok: false, status: 400, error: "The file name is missing or not allowed." };
  const ext = extensionOf(name);
  if (!(loader.acceptedFormats as readonly string[]).includes(ext)) {
    return { ok: false, status: 415, error: `Only ${loader.acceptedFormats.join(", ")} files are accepted. Change this in Loader settings.` };
  }
  return { ok: true, name, ext };
}

/**
 * Streams an upload to disk while hashing it, so a large video never sits in memory.
 * Then: duplicate check by sha256, ffprobe check that it really is the format its
 * name says, and the move into the staging folder. Any failure removes the partial file.
 */
export async function ingestUpload(deps: UploadDeps, rawName: string, body: Readable): Promise<UploadResult> {
  const named = checkUploadName(rawName, deps.loader);
  if (!named.ok) {
    body.resume();
    return named;
  }
  const ffprobe = await deps.findExecutable("ffprobe");
  if (ffprobe === null) {
    body.resume();
    return { ok: false, status: 500, error: "ffprobe is not installed, so videos can't be checked. See the AI Engines card." };
  }

  const dirs = mediaDirs(deps.dataDir, deps.loader.stagingDir);
  await mkdir(dirs.incoming, { recursive: true });
  const id = (deps.newId ?? randomUUID)();
  const partial = path.join(dirs.incoming, `${id}.part`);
  const hash = createHash("sha256");
  // Fields, not locals: the stream callback updates them after TypeScript's flow analysis.
  const meterState = { size: 0, tooLarge: false };

  // Past the limit, the rest of the body is read and thrown away rather than the
  // connection being cut, so the browser gets a clear 413 instead of a reset.
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      meterState.size += chunk.length;
      if (meterState.tooLarge || meterState.size > deps.maxBytes) {
        meterState.tooLarge = true;
        done();
        return;
      }
      hash.update(chunk);
      done(null, chunk);
    },
  });

  const discard = (): Promise<void> => rm(partial, { force: true });

  try {
    await pipeline(body, meter, createWriteStream(partial, { flags: "wx" }));
  } catch {
    await discard();
    return { ok: false, status: 400, error: "The upload was interrupted. Try again." };
  }
  if (meterState.tooLarge) {
    await discard();
    return { ok: false, status: 413, error: `The file is larger than ${Math.max(1, Math.round(deps.maxBytes / 1024 / 1024))} MB.` };
  }
  const size = meterState.size;
  if (size === 0) {
    await discard();
    return { ok: false, status: 400, error: "The file is empty." };
  }

  const sha256 = hash.digest("hex");
  const existing = findVideoBySha(deps.db, sha256);
  if (existing !== null) {
    await discard();
    return { ok: false, status: 409, error: `This video is already loaded as ${existing.originalName}.`, videoId: existing.id };
  }

  let info;
  try {
    info = await probeFile(deps.run, ffprobe, partial);
  } catch (err) {
    await discard();
    return { ok: false, status: 415, error: err instanceof MediaError ? err.message : "The file could not be checked." };
  }
  if (!info.hasVideo || !formatMatchesExtension(info.formatName, named.ext)) {
    await discard();
    return { ok: false, status: 415, error: `This file is not a playable ${named.ext} video.` };
  }

  const stored = path.join(dirs.staging, `${id}${named.ext}`);
  try {
    await rename(partial, stored);
    const video = insertVideo(
      deps.db,
      {
        id,
        originalName: named.name,
        sha256,
        storedPath: stored,
        sizeBytes: size,
        durationMs: info.durationMs,
        width: info.width,
        height: info.height,
        batchTag: deps.loader.batchTag,
      },
      deps.now(),
    );
    return { ok: true, video };
  } catch (err) {
    await rm(stored, { force: true });
    await discard();
    // Two uploads of the same file at once: the second loses the UNIQUE race.
    const raced = findVideoBySha(deps.db, sha256);
    if (raced !== null) return { ok: false, status: 409, error: `This video is already loaded as ${raced.originalName}.`, videoId: raced.id };
    throw err;
  }
}
