import path from "node:path";
import { z } from "zod";

/**
 * Antigravity CLI can spend purchased AI credits once the Google AI Pro quota runs
 * out ("Use AI Credits" in agy's /config). The app never allows that, and agy's
 * --settings flag can't switch it off per call ("unknown setting"), so the app reads
 * agy's own config and only uses agy while the setting is explicitly off.
 *
 * Read-only: the app never writes agy's config.
 */

export function agyConfigPath(homeDir: string, platform: NodeJS.Platform): string {
  const p = platform === "win32" ? path.win32 : path.posix;
  return p.join(homeDir, ".gemini", "config", "config.json");
}

const AgyConfigSchema = z.object({
  userSettings: z.object({ useAiCredits: z.boolean().optional() }).loose().optional(),
});

export type AgyCredits =
  | { readonly state: "off" }
  | { readonly state: "on" }
  | { readonly state: "unknown"; readonly reason: string };

export async function readAgyCredits(
  readTextFile: (file: string) => Promise<string>,
  homeDir: string,
  platform: NodeJS.Platform,
): Promise<AgyCredits> {
  let text: string;
  try {
    text = await readTextFile(agyConfigPath(homeDir, platform));
  } catch {
    return { state: "unknown", reason: "Antigravity's settings file could not be read." };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { state: "unknown", reason: "Antigravity's settings file is not valid JSON." };
  }
  const parsed = AgyConfigSchema.safeParse(json);
  if (!parsed.success) return { state: "unknown", reason: "Antigravity's settings file has an unexpected layout." };
  const value = parsed.data.userSettings?.useAiCredits;
  if (value === false) return { state: "off" };
  if (value === true) return { state: "on" };
  return { state: "unknown", reason: "Antigravity's settings don't say whether paid AI credits are off." };
}

export const AGY_CREDITS_FIX =
  "In a terminal run agy, type /config, and turn off Use AI Credits. Then press Check again.";
