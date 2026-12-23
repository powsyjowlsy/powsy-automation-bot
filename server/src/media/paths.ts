import path from "node:path";

export class PathEscapeError extends Error {
  constructor(relative: string) {
    super(`"${relative}" points outside the app's data folder.`);
    this.name = "PathEscapeError";
  }
}

/**
 * Resolves `relative` under `baseDir` and refuses anything that lands outside it
 * (`..`, absolute paths, other drives). The settings schema already blocks these;
 * this is the second line of defence at the point of use.
 */
export function resolveInside(baseDir: string, relative: string): string {
  const base = path.resolve(baseDir);
  const full = path.resolve(base, relative);
  const rel = path.relative(base, full);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new PathEscapeError(relative);
  return full;
}

/** Folders the pipeline writes into, all inside the data folder. */
export interface MediaDirs {
  readonly staging: string;
  readonly incoming: string;
  readonly audio: string;
  readonly work: string;
  readonly edited: string;
}

export function mediaDirs(dataDir: string, stagingDir: string): MediaDirs {
  const staging = resolveInside(dataDir, stagingDir);
  return {
    staging,
    incoming: path.join(staging, ".incoming"),
    audio: resolveInside(dataDir, "audio"),
    work: resolveInside(dataDir, "work"),
    edited: resolveInside(dataDir, "edited"),
  };
}

/** Lower-cased extension of a bare file name, or "" for none. */
export function extensionOf(fileName: string): string {
  return path.extname(fileName).toLowerCase();
}

/**
 * Keeps only the last path segment of an uploaded name and rejects control
 * characters, so the name is safe to store and show. It is never used as a path.
 */
export function cleanUploadName(raw: string): string | null {
  const last = raw.split(/[\\/]/).pop()?.trim() ?? "";
  // eslint-disable-next-line no-control-regex
  if (last.length === 0 || last.length > 512 || /[\u0000-\u001f\u007f]/.test(last)) return null;
  return last;
}
