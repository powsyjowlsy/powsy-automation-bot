import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The app only ever listens on loopback. It is never reachable from other machines. */
export const LOOPBACK_HOST = "127.0.0.1";

const EnvSchema = z.object({
  POWSY_PORT: z.coerce.number().int().min(1024).max(65535).default(4317),
  POWSY_DATA_DIR: z.string().trim().min(1).optional(),
});

export interface AppConfig {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  /** Folder for the SQLite database and media. Git-ignored. */
  readonly dataDir: string;
  /** Built client UI (Vite output). May not exist in development. */
  readonly clientDistDir: string;
}

/** Repo root, whether running from server/src (tsx) or server/dist (node). */
export function defaultRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..");
}

export function loadConfig(env: NodeJS.ProcessEnv, repoRoot: string): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const { POWSY_PORT, POWSY_DATA_DIR } = parsed.data;
  return {
    host: LOOPBACK_HOST,
    port: POWSY_PORT,
    dataDir: path.resolve(POWSY_DATA_DIR ?? path.join(repoRoot, "data")),
    clientDistDir: path.join(repoRoot, "client", "dist"),
  };
}
