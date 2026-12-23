import path from "node:path";
import { z } from "zod";

/**
 * Antigravity CLI can bill outside the user's Google AI plan in three ways: purchased AI
 * credits once the plan's quota runs out, a Google Cloud account, or a Gemini API key.
 * agy's --settings flag can't switch these off per call ("unknown setting"), so the app
 * reads agy's own two settings files and only uses agy while both are fine.
 *
 * Which file holds what (antigravity.google/docs/settings and /docs/cli/install):
 *   ~/.gemini/config/config.json             userSettings.useAiCredits, userSettings.enableAdc
 *   ~/.gemini/antigravity-cli/settings.json  useG1Credits (default false), modelProvider (default "")
 *
 * Read-only: the app never writes agy's settings.
 */

function inGeminiFolder(homeDir: string, platform: NodeJS.Platform, ...parts: string[]): string {
  return (platform === "win32" ? path.win32 : path.posix).join(homeDir, ".gemini", ...parts);
}

export function agyConfigPath(homeDir: string, platform: NodeJS.Platform): string {
  return inGeminiFolder(homeDir, platform, "config", "config.json");
}

export function agySettingsPath(homeDir: string, platform: NodeJS.Platform): string {
  return inGeminiFolder(homeDir, platform, "antigravity-cli", "settings.json");
}

const AgyConfigSchema = z.object({
  userSettings: z.object({ useAiCredits: z.boolean().optional(), enableAdc: z.boolean().optional() }).loose().optional(),
});

const AgySettingsSchema = z.object({ useG1Credits: z.boolean().optional(), modelProvider: z.string().optional() });

export type AgyBilling =
  /** Gemini only uses the user's Google AI plan. The only state in which agy may be called. */
  | { readonly state: "off" }
  | {
      /** Paid credits are on, agy bills a Google Cloud account or API key, or it can't be told. */
      readonly state: "on" | "wrong-account" | "unknown";
      readonly reason: string;
      readonly fix: string;
    };

type Problem = Exclude<AgyBilling, { state: "off" }>;

const CREDITS_FIX =
  "Open a terminal (on Windows, press Start, type Terminal and press Enter). Type agy and press Enter. Type /config and press Enter, and turn Use AI Credits off. Close the terminal, then press Check again.";
const SETTINGS_FILE_FIX = "In a terminal run agy. It shows what is wrong with its settings file. Then press Check again.";

const creditsOn: Problem = {
  state: "on",
  reason: "Use AI Credits is on, so Gemini could buy credits when your quota runs out.",
  fix: CREDITS_FIX,
};
const unknown = (reason: string, fix: string): Problem => ({ state: "unknown", reason, fix });

function isMissing(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

type ReadTextFile = (file: string) => Promise<string>;

/** The file's checked content, "missing", or a sentence that says why it can't be used. */
async function readSettings<T extends object>(
  readTextFile: ReadTextFile,
  file: string,
  schema: z.ZodType<T>,
  name: string,
): Promise<T | "missing" | { readonly problem: string }> {
  let text: string;
  try {
    text = await readTextFile(file);
  } catch (err) {
    return isMissing(err) ? "missing" : { problem: `${name} could not be read.` };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { problem: `${name} is not valid JSON.` };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : { problem: `${name} has an unexpected layout.` };
}

async function checkConfig(readTextFile: ReadTextFile, file: string): Promise<Problem | null> {
  const config = await readSettings(readTextFile, file, AgyConfigSchema, "Antigravity's settings file");
  if (config === "missing") return unknown("Antigravity's settings file could not be read.", CREDITS_FIX);
  if ("problem" in config) return unknown(config.problem, CREDITS_FIX);
  const { useAiCredits, enableAdc } = config.userSettings ?? {};
  if (useAiCredits === true) return creditsOn;
  if (enableAdc === true) {
    return {
      state: "wrong-account",
      reason: "Antigravity is set to bill a Google Cloud account instead of your Google AI plan.",
      fix: "In your user folder, open .gemini/config/config.json and set enableAdc to false. Then press Check again.",
    };
  }
  return useAiCredits === false ? null : unknown("Antigravity's settings don't say whether paid AI credits are off.", CREDITS_FIX);
}

async function checkSettings(readTextFile: ReadTextFile, file: string): Promise<Problem | null> {
  const settings = await readSettings(readTextFile, file, AgySettingsSchema, "Antigravity CLI's settings file");
  // Both settings are off by default, so a file that isn't there turns nothing on.
  if (settings === "missing") return null;
  if ("problem" in settings) return unknown(settings.problem, SETTINGS_FILE_FIX);
  if (settings.useG1Credits === true) return creditsOn;
  const provider = (settings.modelProvider ?? "").trim().toLowerCase();
  if (provider === "") return null;
  const fix = "In your user folder, open .gemini/antigravity-cli/settings.json and remove modelProvider. Then press Check again.";
  return provider === "gemini"
    ? { state: "wrong-account", reason: "Antigravity is set to bill a Gemini API key instead of your Google AI plan.", fix }
    : unknown("Antigravity is set to a model provider this app doesn't know.", fix);
}

/** Whether agy can only use the user's plan. Both files are read each time: they can change while the app runs. */
export async function readAgyBilling(readTextFile: ReadTextFile, homeDir: string, platform: NodeJS.Platform): Promise<AgyBilling> {
  const problems = await Promise.all([
    checkConfig(readTextFile, agyConfigPath(homeDir, platform)),
    checkSettings(readTextFile, agySettingsPath(homeDir, platform)),
  ]);
  // What is certain comes before what isn't.
  for (const state of ["on", "wrong-account", "unknown"] as const) {
    const problem = problems.find((p) => p?.state === state);
    if (problem) return problem;
  }
  return { state: "off" };
}
