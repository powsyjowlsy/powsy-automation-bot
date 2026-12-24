import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The app only ever listens on loopback. It is never reachable from other machines. */
export const LOOPBACK_HOST = "127.0.0.1";

const EnvSchema = z.object({
  POWSY_PORT: z.coerce.number().int().min(1024).max(65535).default(4317),
  POWSY_DATA_DIR: z.string().trim().min(1).optional(),
  /** Largest video upload, in MB. */
  POWSY_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(20_480).default(4096),
});

export interface AppConfig {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  /** Folder for the SQLite database and media. Git-ignored. */
  readonly dataDir: string;
  /** Built client UI (Vite output). May not exist in development. */
  readonly clientDistDir: string;
  /** Caption fonts that come with the app, and the licences of every font it knows. */
  readonly fontsDir: string;
  readonly maxUploadBytes: number;
}

/** Repo root, whether running from server/src (tsx) or server/dist (node). */
export function defaultRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..");
}

/**
 * Where the app's own Claude sign-in lives. Claude Code fills it; the app never lists or
 * opens files in it. It is inside the data folder, so a test copy has its own.
 */
export function claudeSignInDir(dataDir: string): string {
  return path.join(dataDir, "claude-signin");
}

/** Where Claude is asked how much quota is left. It stays empty, so nothing in it can change what Claude does. */
export function quotaCheckDir(dataDir: string): string {
  return path.join(dataDir, "quota-check");
}

/** The version in the app's own package file. */
export function readAppVersion(repoRoot: string): string {
  const text = readFileSync(path.join(repoRoot, "package.json"), "utf8");
  return z.object({ version: z.string().min(1).max(40) }).parse(JSON.parse(text)).version;
}

/**
 * `launched`: a launcher started the app. The program folder is then replaced by every
 * update, so the data must never end up in it, and there is no default place.
 */
export function loadConfig(env: NodeJS.ProcessEnv, repoRoot: string, launched = false): AppConfig {
  if (launched && !path.isAbsolute(env["POWSY_DATA_DIR"]?.trim() ?? "")) {
    throw new Error("Powsy was not told where to keep its data. POWSY_DATA_DIR must be the full path of a folder.");
  }
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const { POWSY_PORT, POWSY_DATA_DIR, POWSY_MAX_UPLOAD_MB } = parsed.data;
  return {
    host: LOOPBACK_HOST,
    port: POWSY_PORT,
    dataDir: path.resolve(POWSY_DATA_DIR ?? path.join(repoRoot, "data")),
    clientDistDir: path.join(repoRoot, "client", "dist"),
    fontsDir: path.join(repoRoot, "server", "fonts"),
    maxUploadBytes: POWSY_MAX_UPLOAD_MB * 1024 * 1024,
  };
}
