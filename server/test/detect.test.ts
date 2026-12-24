import { EngineReportSchema } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { createEngineMonitor, detectEngines, usesOwnPlan, type MonitorDeps } from "../src/engines/detect.js";
import type { ExtraUsage } from "../src/engines/quota.js";
import { findTool } from "../src/proc/findTool.js";
import { childEnv, type RunOptions, type RunResult } from "../src/proc/run.js";
import { fileError } from "./harness.js";

function result(partial: Partial<RunResult>): RunResult {
  return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false, aborted: false, truncated: false, ...partial };
}

const HOME = "/home/u";
const AGY_CONFIG = `${HOME}/.gemini/config/config.json`;
const AGY_SETTINGS = `${HOME}/.gemini/antigravity-cli/settings.json`;
const CLAUDE_FOLDER = "/data/claude-signin";
const CREDITS_OFF = JSON.stringify({ plugins: {}, userSettings: { useAiCredits: false, themeMode: "dark" } });

interface Fake {
  env?: NodeJS.ProcessEnv;
  found?: Record<string, string | null>;
  auth?: RunResult | Error;
  agy?: RunResult;
  agyLogin?: RunResult;
  /** Antigravity's config.json text, or an Error when it can't be read. */
  agyConfig?: string | Error;
  /** Antigravity CLI's own settings.json. Left out, there is none. */
  agySettings?: string;
  claudeStartFails?: boolean;
  /** What Claude last said about usage credits. Left out, it was not asked. */
  extraUsage?: ExtraUsage;
  calls?: string[];
  /** The Claude folder given to each start, with the program's path. */
  folders?: (readonly [string, string | undefined])[];
}

function deps(f: Fake = {}): MonitorDeps {
  const found = f.found ?? { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: null };
  return {
    env: f.env ?? {},
    platform: "darwin",
    homeDir: HOME,
    extraUsage: () => f.extraUsage ?? null,
    now: () => new Date("2026-12-21T00:00:00Z"),
    findExecutable: (name) => Promise.resolve(found[name] ?? null),
    claudeStart: () => {
      if (f.claudeStartFails === true) return Promise.reject(new Error("The app's own folder for Claude could not be made."));
      const command = found["claude"] ?? null;
      return Promise.resolve(command === null ? null : { command, env: childEnv({}, CLAUDE_FOLDER), folder: CLAUDE_FOLDER });
    },
    readTextFile: (file) => {
      const text = file === AGY_CONFIG ? (f.agyConfig ?? CREDITS_OFF) : file === AGY_SETTINGS ? f.agySettings : undefined;
      if (text === undefined) return Promise.reject(fileError("ENOENT"));
      return text instanceof Error ? Promise.reject(text) : Promise.resolve(text);
    },
    run: (command: string, options: RunOptions) => {
      f.calls?.push(`${command} ${options.args.join(" ")}`);
      f.folders?.push([command, options.env?.["CLAUDE_CONFIG_DIR"]]);
      if (command === "/bin/claude") {
        const auth = f.auth ?? result({ stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "private@example.com" }) });
        return auth instanceof Error ? Promise.reject(auth) : Promise.resolve(auth);
      }
      if (command === "/bin/agy" && options.args[0] === "login") return Promise.resolve(f.agyLogin ?? result({ exitCode: 0 }));
      if (command === "/bin/agy") {
        return Promise.resolve(f.agy ?? result({ stdout: JSON.stringify({ status: "success", response: "OK", error: null }) }));
      }
      return Promise.resolve(result({ stdout: `${command.split("/").pop() ?? ""} version 7.0\nmore` }));
    },
  };
}

const byId = (r: Awaited<ReturnType<typeof detectEngines>>, id: string) => r.checks.find((c) => c.id === id);
const quick = { deep: false } as const;
const deep = { deep: true } as const;

describe("detectEngines", () => {
  it("is ready with Claude and FFmpeg, and Gemini off when agy is missing", async () => {
    const r = await detectEngines(deps(), quick);
    expect(r.ready).toBe(true);
    expect(r.engines).toEqual({ "claude-cli": true, "antigravity-cli": false });
    expect(r.transcription).toBe(false);
    expect(byId(r, "antigravity")?.status).toBe("warn");
    expect(byId(r, "antigravity")?.required).toBe(false);
    expect(byId(r, "ffmpeg")?.detail).toBe("ffmpeg version 7.0");
    expect(byId(r, "agy-credits")?.detail).toContain("not installed");
    expect(r.checks.some((c) => c.id === ("whisper" as string))).toBe(false);
  });

  it("asks Claude for its status in the app's own folder, and gives that folder to nothing else", async () => {
    const folders: (readonly [string, string | undefined])[] = [];
    await detectEngines(deps({ folders, found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" } }), deep);
    expect(folders.length).toBe(4);
    for (const [command, folder] of folders) expect(folder).toBe(command === "/bin/claude" ? CLAUDE_FOLDER : undefined);
  });

  it("keeps Claude off, and starts nothing, when its own folder can't be made", async () => {
    const calls: string[] = [];
    const r = await detectEngines(deps({ claudeStartFails: true, calls }), quick);
    expect(byId(r, "claude-login")).toMatchObject({ status: "fail", detail: "The app's own folder for Claude could not be made." });
    expect(r.engines["claude-cli"]).toBe(false);
    expect(calls.some((c) => c.startsWith("/bin/claude"))).toBe(false);
  });

  it("never echoes account details from claude auth status", async () => {
    const r = await detectEngines(deps(), quick);
    expect(JSON.stringify(r)).not.toContain("private@example.com");
  });

  it.each(["anthropic_api_key", "GEMINI_API_KEY", "Google_Api_Key"])("fails when %s is set, without echoing it", async (name) => {
    const r = await detectEngines(deps({ env: { [name]: "secret-value" } }), quick);
    expect(byId(r, "api-keys-env")?.status).toBe("fail");
    expect(r.ready).toBe(false);
    expect(r.engines["claude-cli"]).toBe(false);
    expect(JSON.stringify(r)).not.toContain("secret-value");
  });

  it("ignores empty key variables", async () => {
    const r = await detectEngines(deps({ env: { ANTHROPIC_API_KEY: "  ", GEMINI_API_KEY: "" } }), quick);
    expect(byId(r, "api-keys-env")?.status).toBe("ok");
  });

  it("fails when Claude Code is signed in with an API key", async () => {
    const r = await detectEngines(deps({ auth: result({ stdout: JSON.stringify({ authMethod: "api_key" }) }) }), quick);
    expect(byId(r, "claude-login")?.status).toBe("fail");
    expect(byId(r, "claude-login")?.detail).toContain("api_key");
    expect(r.engines["claude-cli"]).toBe(false);
  });

  it("fails when not signed in (exit code 1, no JSON)", async () => {
    const r = await detectEngines(deps({ auth: result({ exitCode: 1, stdout: "Not logged in" }) }), quick);
    expect(byId(r, "claude-login")?.status).toBe("fail");
  });

  it("calls the plans by the same names as the cards", async () => {
    const good = await detectEngines(deps(), quick);
    expect(byId(good, "claude-login")?.detail).toBe("Signed in with your Claude plan.");
    expect(byId(good, "api-keys-env")?.detail).toBe("No API key variables are set, so AI work uses your Claude plan and your Google AI plan.");
    const withKey = await detectEngines(deps({ env: { GEMINI_API_KEY: "made-up" } }), quick);
    expect(byId(withKey, "api-keys-env")?.detail).toBe("GEMINI_API_KEY is set. A CLI that sees one bills API usage instead of your Claude plan or your Google AI plan.");
  });

  it.each<[string, RunResult | Error]>([
    ["can't be read", result({ exitCode: 0, stdout: "garbage" })],
    ["comes too late", result({ exitCode: null, timedOut: true })],
    ["never comes, because Claude can't be started", new Error("no")],
  ])("gives Claude no work when the login status %s, because it could be any account", async (_what, auth) => {
    const r = await detectEngines(deps({ auth }), quick);
    expect(byId(r, "claude-login")?.status).toBe("fail");
    expect(byId(r, "claude-login")?.fix).not.toBeNull();
    expect(r.engines["claude-cli"]).toBe(false);
    expect(r.ready).toBe(false);
  });

  it("fails both Claude checks when claude is missing", async () => {
    const r = await detectEngines(deps({ found: { claude: null, ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe" } }), quick);
    expect(byId(r, "claude-installed")?.status).toBe("fail");
    expect(byId(r, "claude-login")?.status).toBe("fail");
    expect(r.ready).toBe(false);
  });

  it("fails when ffmpeg is missing", async () => {
    const r = await detectEngines(deps({ found: { claude: "/bin/claude", ffmpeg: null, ffprobe: "/bin/ffprobe" } }), quick);
    expect(byId(r, "ffmpeg")?.status).toBe("fail");
    expect(byId(r, "ffmpeg")?.fix).toContain("brew install ffmpeg");
  });

  describe("Antigravity", () => {
    const withAgy = (agy?: RunResult, calls?: string[]) =>
      deps({
        found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" },
        ...(agy ? { agy } : {}),
        ...(calls ? { calls } : {}),
      });

    it("only checks the login on a quick check, never sends a prompt", async () => {
      const calls: string[] = [];
      const r = await detectEngines(withAgy(undefined, calls), quick);
      expect(calls.filter((c) => c.startsWith("/bin/agy"))).toEqual(["/bin/agy login --status"]);
      expect(byId(r, "antigravity")?.status).toBe("ok");
      expect(byId(r, "antigravity")?.detail).toContain("first real call is the test");
      // Signed in and paid credits off is enough: no test prompt needed first.
      expect(r.engines["antigravity-cli"]).toBe(true);
      expect(r.transcription).toBe(true);
    });

    it("says when agy is installed but signed out", async () => {
      const d = deps({
        found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" },
        agyLogin: result({ exitCode: 1 }),
      });
      const r = await detectEngines(d, quick);
      expect(byId(r, "antigravity")?.fix).toContain("press Sign in to Antigravity");
    });

    it("turns Gemini on when a deep check's test prompt works", async () => {
      const calls: string[] = [];
      const r = await detectEngines(withAgy(undefined, calls), deep);
      expect(calls).toContain("/bin/agy -p Reply with only the word OK. --output-format json --no-server");
      expect(byId(r, "antigravity")?.status).toBe("ok");
      expect(byId(r, "agy-credits")?.status).toBe("ok");
      expect(r.engines["antigravity-cli"]).toBe(true);
      expect(r.transcription).toBe(true);
    });

    const agyFound = { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" };

    it.each<[string, Fake]>([
      ["paid AI credits are on", { agyConfig: JSON.stringify({ userSettings: { useAiCredits: true } }) }],
      ["the other credits switch is on", { agySettings: JSON.stringify({ useG1Credits: true }) }],
      ["it uses an API key", { agySettings: JSON.stringify({ modelProvider: "gemini" }) }],
      ["it uses a Google Cloud account", { agyConfig: JSON.stringify({ userSettings: { useAiCredits: false, enableAdc: true } }) }],
      ["the setting is missing", { agyConfig: JSON.stringify({ userSettings: {} }) }],
      ["the settings can't be read", { agyConfig: new Error("EACCES") }],
    ])("sends no test prompt when %s, because it could be billed", async (_label, files) => {
      const calls: string[] = [];
      await detectEngines(deps({ found: agyFound, calls, ...files }), deep);
      expect(calls.filter((c) => c.startsWith("/bin/agy"))).toEqual(["/bin/agy login --status"]);
    });

    it("says that nobody is signed in when a test can't be sent either", async () => {
      const r = await detectEngines(deps({ found: agyFound, agyConfig: "{oops", agyLogin: result({ exitCode: 1 }) }), deep);
      expect(byId(r, "antigravity")?.detail).toContain("not signed in");
    });

    it("keeps Gemini off when paid AI credits are on, and says that no test prompt was sent", async () => {
      const r = await detectEngines(deps({ found: agyFound, agyConfig: JSON.stringify({ userSettings: { useAiCredits: true } }) }), deep);
      expect(byId(r, "antigravity")?.status).toBe("warn");
      expect(byId(r, "antigravity")?.detail).toContain("No test prompt was sent");
      expect(byId(r, "agy-credits")?.status).toBe("fail");
      expect(byId(r, "agy-credits")?.fix).toContain("/config");
      expect(r.engines["antigravity-cli"]).toBe(false);
      expect(r.transcription).toBe(false);
      expect(r.ready).toBe(true);
    });

    it.each([
      ["the other credits switch is on", { agySettings: JSON.stringify({ useG1Credits: true }) }, "/config"],
      ["it uses an API key", { agySettings: JSON.stringify({ modelProvider: "gemini" }) }, "modelProvider"],
      ["it uses a Google Cloud account", { agyConfig: JSON.stringify({ userSettings: { useAiCredits: false, enableAdc: true } }) }, "enableAdc"],
    ])("keeps Gemini off and names the setting when %s", async (_label, files, setting) => {
      const r = await detectEngines(deps({ found: agyFound, ...files }), deep);
      expect(byId(r, "agy-credits")?.status).toBe("fail");
      expect(byId(r, "agy-credits")?.fix).toContain(setting);
      expect(r.engines["antigravity-cli"]).toBe(false);
    });

    it.each([
      ["the setting is missing", JSON.stringify({ userSettings: {} })],
      ["the file is not JSON", "{oops"],
      ["the file can't be read", new Error("EACCES")],
    ])("keeps Gemini off when %s", async (_label, agyConfig) => {
      const r = await detectEngines(deps({ found: agyFound, agyConfig }), deep);
      expect(byId(r, "agy-credits")?.status).toBe("warn");
      expect(r.engines["antigravity-cli"]).toBe(false);
    });

    it("says that nobody is signed in when that is why the test prompt failed", async () => {
      const calls: string[] = [];
      const r = await detectEngines(deps({ found: agyFound, calls, agy: result({ exitCode: 1, stderr: "Authentication required." }), agyLogin: result({ exitCode: 1 }) }), deep);
      expect(byId(r, "antigravity")?.detail).toBe("Antigravity CLI is installed but not signed in.");
      expect(calls.filter((c) => c.startsWith("/bin/agy")).at(-1)).toBe("/bin/agy login --status");
    });

    it("explains the empty-output bug", async () => {
      const r = await detectEngines(withAgy(result({ stdout: "" })), deep);
      expect(byId(r, "antigravity")?.status).toBe("warn");
      expect(byId(r, "antigravity")?.detail).toContain("issues/76");
    });

    it("warns on an error result or a timeout", async () => {
      const err = await detectEngines(withAgy(result({ exitCode: 1, stdout: JSON.stringify({ status: "error", error: "auth" }) })), deep);
      expect(byId(err, "antigravity")?.status).toBe("warn");
      const slow = await detectEngines(withAgy(result({ timedOut: true, exitCode: null })), deep);
      expect(byId(slow, "antigravity")?.detail).toContain("timed out");
    });
  });
});

describe("createEngineMonitor", () => {
  it("shares one in-flight run between concurrent quick callers", async () => {
    const calls: string[] = [];
    const monitor = createEngineMonitor(deps({ calls }));
    const [a, b] = await Promise.all([monitor.run(quick), monitor.run(quick)]);
    expect(a).toBe(b);
    expect(calls.filter((c) => c.startsWith("/bin/claude")).length).toBe(1);
    expect(monitor.latest()).toBe(a);
  });

  it("queues a deep run behind a quick one instead of overlapping", async () => {
    const calls: string[] = [];
    const d = deps({ calls, found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" } });
    const monitor = createEngineMonitor(d);
    const [a, b] = await Promise.all([monitor.run(quick), monitor.run(deep)]);
    expect(a).not.toBe(b);
    expect(a.checks.find((c) => c.id === "antigravity")?.detail).toContain("Signed in");
    expect(b.checks.find((c) => c.id === "antigravity")?.detail).toContain("test prompt worked");
    expect(monitor.latest()).toBe(b);
  });

  it("remembers the last test prompt result on quick runs", async () => {
    const calls: string[] = [];
    const d = deps({ calls, found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" } });
    const monitor = createEngineMonitor(d);
    await monitor.run(deep);
    const later = await monitor.run(quick);
    expect(later.engines["antigravity-cli"]).toBe(true);
    expect(calls.filter((c) => c.startsWith("/bin/agy -p")).length).toBe(1);
  });

  it("notices a lost Gemini sign-in although a test prompt worked before", async () => {
    const calls: string[] = [];
    const fake: Fake = { calls, found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" } };
    const monitor = createEngineMonitor(deps(fake));
    await monitor.run(deep);
    fake.agyLogin = result({ exitCode: 1 });
    const out = await monitor.run(quick);
    expect(out.engines["antigravity-cli"]).toBe(false);
    expect(out.checks.find((c) => c.id === "antigravity")?.detail).toContain("not signed in");
    // After signing in again the old result says nothing about the new sign-in.
    fake.agyLogin = result({ exitCode: 0 });
    const back = await monitor.run(quick);
    expect(back.engines["antigravity-cli"]).toBe(true);
    expect(back.checks.find((c) => c.id === "antigravity")?.detail).toContain("first real call is the test");
    expect(calls.filter((c) => c.startsWith("/bin/agy -p")).length).toBe(1);
  });

  it("finds a tool that was installed while the app is open", async () => {
    const installed = new Set<string>();
    const findExecutable = (name: string) =>
      findTool(name, { env: { PATH: "/usr/bin" }, platform: "darwin", homeDir: HOME, isExecutable: (file) => Promise.resolve(installed.has(file)), run: () => Promise.reject(new Error("not used")) });
    const monitor = createEngineMonitor({ ...deps(), findExecutable });
    expect((await monitor.run(quick)).checks.find((c) => c.id === "ffmpeg")?.status).toBe("fail");
    installed.add("/opt/homebrew/bin/ffmpeg");
    expect((await monitor.run(quick)).checks.find((c) => c.id === "ffmpeg")?.status).toBe("ok");
  });

  describe("usage credits in the Claude account", () => {
    const row = (r: Awaited<ReturnType<typeof detectEngines>> | null) => r?.checks.find((c) => c.id === "claude-extra-usage");

    it("keep Claude off while they are on, and say how to turn them off", async () => {
      const seen: boolean[] = [];
      const monitor = createEngineMonitor(deps({ extraUsage: "on", found: { claude: "/bin/claude", ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", agy: "/bin/agy" } }), (r) => {
        seen.push(r.ready);
      });
      const r = await monitor.run(quick);
      expect(r.ready).toBe(false);
      expect(r.engines).toEqual({ "claude-cli": false, "antigravity-cli": true });
      expect(row(r)).toMatchObject({ status: "fail", required: true });
      expect(row(r)?.detail).toContain("Usage credits (also called extra usage) are on");
      expect(row(r)?.fix).toContain('Turn off "Usage credits" in Claude under Settings > Usage, at https://claude.ai/settings/usage');
      expect(seen).toEqual([false]);
      expect(EngineReportSchema.safeParse(r).success).toBe(true);
    });

    it("don't block Claude when they are off, or when that is unknown", async () => {
      const off = await createEngineMonitor(deps({ extraUsage: "off" })).run(quick);
      expect(off).toMatchObject({ ready: true, engines: { "claude-cli": true } });
      expect(row(off)?.status).toBe("ok");
      const unknown = await createEngineMonitor(deps({ extraUsage: "unknown" })).run(quick);
      expect(unknown).toMatchObject({ ready: true, engines: { "claude-cli": true } });
      expect(row(unknown)?.status).toBe("warn");
      expect(row(unknown)?.detail).toContain("couldn't check");
    });

    it("are not mentioned before Claude was asked, or without a sign-in with a Claude plan", async () => {
      expect(row(await createEngineMonitor(deps()).run(quick))).toBeUndefined();
      for (const authMethod of ["none", "api_key"]) {
        const monitor = createEngineMonitor(deps({ extraUsage: "on", auth: result({ stdout: JSON.stringify({ authMethod }) }) }));
        expect(row(await monitor.run(quick))).toBeUndefined();
      }
    });

    it("show in the last report as soon as Claude was asked, without another check", async () => {
      const calls: string[] = [];
      const fake: Fake = { calls };
      const monitor = createEngineMonitor(deps(fake));
      const first = await monitor.run(quick);
      expect(monitor.latest()).toBe(first);
      const before = calls.length;
      fake.extraUsage = "on";
      expect(monitor.latest()).toMatchObject({ ready: false, engines: { "claude-cli": false } });
      // The pipeline tells reports apart by which object it gets.
      expect(monitor.latest()).toBe(monitor.latest());
      fake.extraUsage = "off";
      expect(monitor.latest()).toMatchObject({ ready: true, engines: { "claude-cli": true } });
      expect(calls).toHaveLength(before);
    });

    it("are only asked about an account that uses its own plan, and never with an API key set", async () => {
      const using = async (fake: Fake): Promise<boolean> => {
        const monitor = createEngineMonitor(deps(fake));
        expect(usesOwnPlan(monitor, "claude-cli")).toBe(false);
        await monitor.run(quick);
        return usesOwnPlan(monitor, "claude-cli");
      };
      expect(await using({})).toBe(true);
      expect(await using({ env: { ANTHROPIC_API_KEY: "made-up" } })).toBe(false);
      for (const authMethod of ["none", "api_key", "oauth_token", "third_party"]) expect(await using({ auth: result({ stdout: JSON.stringify({ authMethod }) }) })).toBe(false);
      expect(await using({ auth: result({ exitCode: null, timedOut: true }) })).toBe(false);
    });
  });

  it("reports every run to the callback", async () => {
    const seen: boolean[] = [];
    const monitor = createEngineMonitor(deps(), (r) => {
      seen.push(r.ready);
    });
    await monitor.run(quick);
    await monitor.run(quick);
    expect(seen).toEqual([true, true]);
  });
});
