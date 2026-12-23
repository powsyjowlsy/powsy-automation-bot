import { describe, expect, it } from "vitest";
import { agyConfigPath, agySettingsPath, readAgyBilling } from "../src/engines/agyConfig.js";
import { fileError } from "./harness.js";

const HOME = "/home/u";
const CONFIG = agyConfigPath(HOME, "darwin");
const SETTINGS = agySettingsPath(HOME, "darwin");

/** Reads the two files' made-up contents; an Error stands for a file that can't be read. */
async function read(config: unknown, settings: unknown): Promise<string> {
  const files = new Map([
    [CONFIG, config],
    [SETTINGS, settings],
  ]);
  const billing = await readAgyBilling(
    (file) => {
      const content = files.get(file);
      if (content instanceof Error) return Promise.reject(content);
      return Promise.resolve(typeof content === "string" ? content : JSON.stringify(content));
    },
    HOME,
    "darwin",
  );
  return billing.state;
}

const missing = fileError("ENOENT");
const unreadable = fileError("EACCES");
const user = (settings: Record<string, unknown>) => ({ plugins: {}, userSettings: { themeMode: "dark", ...settings } });

const CONFIGS: readonly (readonly [string, unknown, string])[] = [
  ["credits off", user({ useAiCredits: false }), "off"],
  ["credits off and Google Cloud off", user({ useAiCredits: false, enableAdc: false }), "off"],
  ["credits on", user({ useAiCredits: true }), "on"],
  ["Google Cloud on", user({ useAiCredits: false, enableAdc: true }), "wrong-account"],
  ["Google Cloud on, credits not said", user({ enableAdc: true }), "wrong-account"],
  ["credits not said", user({}), "unknown"],
  ["no user settings", {}, "unknown"],
  ["credits in an odd shape", user({ useAiCredits: "false" }), "unknown"],
  ["Google Cloud in an odd shape", user({ useAiCredits: false, enableAdc: "true" }), "unknown"],
  ["not an object", [], "unknown"],
  ["broken JSON", "{oops", "unknown"],
  ["empty", "", "unknown"],
  ["missing", missing, "unknown"],
  ["unreadable", unreadable, "unknown"],
];

const SETTINGS_FILES: readonly (readonly [string, unknown, string])[] = [
  ["missing", missing, "off"],
  ["says nothing", { theme: "dark" }, "off"],
  ["credits off", { useG1Credits: false, modelProvider: "" }, "off"],
  ["credits on", { useG1Credits: true }, "on"],
  ["API key", { modelProvider: "gemini" }, "wrong-account"],
  ["API key, odd letter case", { modelProvider: " Gemini" }, "wrong-account"],
  ["a provider the app doesn't know", { modelProvider: "acme" }, "unknown"],
  ["credits in an odd shape", { useG1Credits: "on" }, "unknown"],
  ["provider in an odd shape", { modelProvider: { name: "gemini" } }, "unknown"],
  ["not an object", [], "unknown"],
  ["broken JSON", "{oops", "unknown"],
  ["empty", "", "unknown"],
  ["unreadable", unreadable, "unknown"],
];

/** The clearest bad news wins; "off" needs both files to be fine. */
const worst = (a: string, b: string): string => ["on", "wrong-account", "unknown"].find((s) => a === s || b === s) ?? "off";

const PAIRS = CONFIGS.flatMap(([configName, config, a]) =>
  SETTINGS_FILES.map(([settingsName, settings, b]) => ({ configName, config, settingsName, settings, expected: worst(a, b) })),
);

describe("readAgyBilling", () => {
  it("looks at Antigravity's two files", () => {
    expect(agyConfigPath("C:\\Users\\me", "win32")).toBe("C:\\Users\\me\\.gemini\\config\\config.json");
    expect(agySettingsPath("C:\\Users\\me", "win32")).toBe("C:\\Users\\me\\.gemini\\antigravity-cli\\settings.json");
  });

  it.each(PAIRS)("config: $configName, settings: $settingsName, gives $expected", async ({ config, settings, expected }) => {
    await expect(read(config, settings)).resolves.toBe(expected);
  });

  it("says which setting to change", async () => {
    const adc = await readAgyBilling((f) => (f === CONFIG ? Promise.resolve(JSON.stringify(user({ useAiCredits: false, enableAdc: true }))) : Promise.reject(missing)), HOME, "darwin");
    expect(adc.state === "off" ? null : adc.fix).toContain("enableAdc");
    const key = await readAgyBilling((f) => Promise.resolve(JSON.stringify(f === CONFIG ? user({ useAiCredits: false }) : { modelProvider: "gemini" })), HOME, "darwin");
    expect(key.state === "off" ? null : key.fix).toContain("modelProvider");
  });

  it("never repeats what the files hold", async () => {
    const billing = await readAgyBilling(() => Promise.resolve(JSON.stringify({ modelProvider: "secret-value", userSettings: { useAiCredits: "secret-value" } })), HOME, "darwin");
    expect(JSON.stringify(billing)).not.toContain("secret-value");
  });
});
