import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EngineReport } from "@powsy/shared";
import { claudeSignInDir, defaultRepoRoot, quotaCheckDir } from "../src/config.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { MIGRATIONS, runMigrations, type Migration } from "../src/db/migrations.js";
import { CaptionPreviews } from "../src/editing/preview.js";
import { agyConfigPath, agySettingsPath } from "../src/engines/agyConfig.js";
import { createClaudeStarter, type ClaudeStarter } from "../src/engines/claudeStart.js";
import { ClaudeUsage } from "../src/engines/claudeUsage.js";
import { Connections, type ConnectionsDeps } from "../src/engines/connections.js";
import { usesOwnPlan, type AccountMonitor, type Accounts } from "../src/engines/detect.js";
import { InstallTools, type InstallToolsDeps } from "../src/engines/installTools.js";
import type { Fetch } from "../src/fonts/download.js";
import { FontStore } from "../src/fonts/store.js";
import { Pipeline } from "../src/pipeline/orchestrator.js";
import type { InstallWindow, InstallWindowOptions } from "../src/proc/installWindow.js";
import { childEnv, type RunOptions, type RunResult } from "../src/proc/run.js";
import { fakeFonts } from "./fakeFonts.js";
import type { SignInWindow, SignInWindowOptions, WindowEnd } from "../src/proc/signInWindow.js";

/*
 * A pipeline wired to fake tools, for tests that must pass on CI machines that have
 * no FFmpeg, no Claude Code and no Antigravity CLI. Every call is recorded.
 */

export function result(partial: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false, aborted: false, truncated: false, ...partial };
}

export const HOME = "/home/test";
export const AGY_CONFIG_PATH = agyConfigPath(HOME, process.platform);
export const AGY_SETTINGS_PATH = agySettingsPath(HOME, process.platform);

/** A file error as Node reports it, such as ENOENT for a missing file. */
export function fileError(code: string): Error {
  return Object.assign(new Error(`${code}: made up for a test`), { code });
}

export interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly stdin: string | undefined;
  /** The Claude folder the program was given. Undefined for every other program. */
  readonly claudeFolder: string | undefined;
  readonly timeoutMs: number;
}

export const PROBE_MP4 = JSON.stringify({
  streams: [
    { codec_type: "video", width: 1080, height: 1920 },
    { codec_type: "audio" },
  ],
  format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.5" },
});

const WRONG_FOLDER = "Claude was started without the app's own folder.";
const FFMPEG_FILTERS = ["ass", "tonemap", "zscale"].map((name) => ` .. ${name}  V->V  A filter.`).join("\n");
const LOUDNESS_REPORT = '{ "input_i": "-14.0" }';

export function claudeOk(structured: unknown): RunResult {
  return result({
    stdout: JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: JSON.stringify(structured),
      structured_output: structured,
      usage: { input_tokens: 2, cache_creation_input_tokens: 9000, output_tokens: 150 },
    }),
  });
}

export function agyOk(structured: unknown): RunResult {
  return result({
    stdout: JSON.stringify({ status: "SUCCESS", structured_output: structured, usage: { input_tokens: 5000, output_tokens: 900, cache_read_tokens: 30000 } }),
  });
}

export const UNDERSTOOD = { transcript: "Ang ganda ng bamboo toothbrush na ito, ninety nine pesos lang.", language: "tl-en", onScreen: "A person holds up a bamboo toothbrush in a bathroom." };

export const REVIEW_PASS = { verdict: "pass", problems: [], change: { trim: "keep", startAtSec: 0, captions: "keep" } };

/** The prompt of an AI call: Claude reads it from stdin, agy takes it as an argument. */
export function promptOf(call: Call): string {
  return (call.command === "/bin/claude" ? call.stdin : call.command === "/bin/agy" ? call.args[1] : undefined) ?? "";
}

export const isReview = (call: Call): boolean => promptOf(call).startsWith("You review one edited short video");

/** A review answer in the shape the called engine prints. */
export function reviewOk(call: Call, answer: unknown): RunResult {
  return call.command === "/bin/claude" ? claudeOk(answer) : agyOk(answer);
}

export function captionsFor(platforms: readonly string[]): unknown {
  return { posts: platforms.map((platform) => ({ platform, caption: `Sulit na sulit for ${platform}!`, hashtags: ["#bamboo", "Eco Friendly", "#bamboo"] })) };
}

export interface Harness {
  /** Another one after `restart`, so read it from here each time. */
  readonly db: Db;
  readonly dataDir: string;
  readonly calls: Call[];
  /** Another one after `restart`. */
  readonly pipeline: Pipeline;
  readonly engines: AccountMonitor;
  /** Programs that are not installed. */
  readonly missing: Set<string>;
  clock: Date;
  /** The last engine check. */
  report: EngineReport;
  /** Makes a fresh engine check. By default it finds what the last one found. */
  check: () => EngineReport | Promise<EngineReport>;
  /** The newest engine check, as the engine monitor gives it. */
  latest: () => EngineReport;
  /** What is asked before every call to Claude. By default usage credits are off, and nothing is started to find out. */
  claudeUsage: Pick<ClaudeUsage, "ensure">;
  /** What the tools last said about their sign-ins. By default nobody has asked them. */
  accounts: () => Accounts | null;
  agyConfig: string;
  /** Antigravity CLI's own settings file. Null: there is none, as on a fresh install. */
  agySettings: string | null;
  probe: (file: string) => RunResult;
  /** Answers an FFmpeg run instead of the default below; null leaves it to the default. */
  ffmpeg: (call: Call) => RunResult | null;
  claude: (call: Call) => RunResult;
  agy: (call: Call) => RunResult;
  /** Answers RVS Revise's calls to either engine, before `claude` and `agy` are asked. */
  review: (call: Call) => RunResult;
  /** Closes the app and opens it again on the same data. Needs a database on disk. */
  readonly restart: () => void;
  readonly cleanup: () => void;
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly claudeStart: ClaudeStarter;
  readonly readTextFile: (file: string) => Promise<string>;
}

export function readyReport(gemini: boolean): EngineReport {
  return {
    checkedAt: "2026-12-21T00:00:00.000Z",
    ready: true,
    engines: { "claude-cli": true, "antigravity-cli": gemini },
    transcription: gemini,
    checks: [{ id: "api-keys-env", label: "No API keys", required: true, status: "ok", detail: "none", fix: null }],
  };
}

/**
 * The app's database, without the wait for the disk after every change. On a busy disk that is
 * most of a test's time, and only a power cut needs it: a restart of the app finds everything.
 */
function openForTest(file: string): Db {
  const db = openDatabase(file);
  db.exec("PRAGMA synchronous = OFF");
  return db;
}

/** `migrations` can stop short of the newest, to stand in for a database an older version left. */
export function createHarness(migrations: readonly Migration[] = MIGRATIONS, storage: "memory" | "disk" = "memory"): Harness {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "powsy-test-"));
  const dbFile = storage === "disk" ? path.join(dataDir, "powsy.sqlite") : ":memory:";
  const db = openForTest(dbFile);
  runMigrations(db, migrations);
  const calls: Call[] = [];
  const claudeFolder = claudeSignInDir(dataDir);
  const missing = new Set<string>();
  const findExecutable = (name: string): Promise<string | null> => Promise.resolve(missing.has(name) ? null : `/bin/${name}`);

  const h: Harness = {
    db,
    dataDir,
    calls,
    missing,
    clock: new Date("2026-12-21T02:00:00.000Z"), // 10:00 in Manila, a Monday
    report: readyReport(true),
    check: () => h.report,
    latest: () => h.report,
    claudeUsage: { ensure: () => Promise.resolve("off") },
    accounts: () => null,
    agyConfig: JSON.stringify({ userSettings: { useAiCredits: false } }),
    agySettings: null,
    probe: () => result({ stdout: PROBE_MP4 }),
    ffmpeg: () => null,
    claude: () => claudeOk(captionsFor(["tiktok"])),
    agy: () => agyOk(UNDERSTOOD),
    review: (call) => reviewOk(call, REVIEW_PASS),
    restart: () => {
      if (storage !== "disk") throw new Error("Only a database on disk outlives a restart.");
      h.db.close();
      Object.assign(h, { db: openForTest(dbFile) });
      Object.assign(h, { pipeline: newPipeline() });
    },
    cleanup: () => {
      h.db.close();
      rmSync(dataDir, { recursive: true, force: true });
      // A refused start can be hidden by a fallback, so it is checked again here.
      if (calls.some((c) => c.command === "/bin/claude" && c.claudeFolder !== claudeFolder)) throw new Error(WRONG_FOLDER);
    },
    run: (command, options) => {
      const call: Call = { command, args: options.args, cwd: options.cwd, stdin: options.stdin, claudeFolder: options.env?.["CLAUDE_CONFIG_DIR"], timeoutMs: options.timeoutMs };
      calls.push(call);
      // So every test that reaches Claude also proves it got the app's folder.
      if (command === "/bin/claude" && call.claudeFolder !== claudeFolder) return Promise.reject(new Error(WRONG_FOLDER));
      if (command === "/bin/ffprobe") return Promise.resolve(h.probe(options.args[options.args.length - 1] ?? ""));
      if (command === "/bin/ffmpeg") {
        const own = h.ffmpeg(call);
        if (own !== null) return Promise.resolve(own);
        const out = options.args[options.args.length - 1];
        if (out === "-filters") return Promise.resolve(result({ stdout: FFMPEG_FILTERS }));
        // A run that only analyses ("-f null -") writes nothing; loudness runs read a report.
        if (out === "-") return Promise.resolve(result({ stderr: LOUDNESS_REPORT }));
        // Write the output file, as FFmpeg would, so later steps find it.
        if (out !== undefined) writeFileSync(out, "fake");
        return Promise.resolve(result());
      }
      if (isReview(call)) return Promise.resolve(h.review(call));
      if (command === "/bin/claude") return Promise.resolve(h.claude(call));
      if (command === "/bin/agy") return Promise.resolve(h.agy(call));
      return Promise.resolve(result({ exitCode: 127 }));
    },
    findExecutable,
    // The user's own folder is set here, as it can be on a real computer. It must never be used.
    claudeStart: createClaudeStarter({ env: { PATH: "/bin", CLAUDE_CONFIG_DIR: "/home/test/.claude" }, folder: claudeFolder, findExecutable }),
    readTextFile: (file) => {
      if (file === AGY_CONFIG_PATH) return Promise.resolve(h.agyConfig);
      if (file === AGY_SETTINGS_PATH && h.agySettings !== null) return Promise.resolve(h.agySettings);
      return Promise.reject(fileError("ENOENT"));
    },
    engines: {
      latest: () => h.latest(),
      run: async () => {
        h.report = await h.check();
        return h.report;
      },
      accounts: () => h.accounts(),
    },
    pipeline: undefined as unknown as Pipeline,
  };

  const newPipeline = (): Pipeline =>
    new Pipeline({
      db: h.db,
      dataDir,
      engines: h.engines,
      fonts: { forCaptions: () => Promise.resolve(fakeFonts()) },
      run: h.run,
      findExecutable: h.findExecutable,
      claudeStart: h.claudeStart,
      claudeUsage: { ensure: (signal) => h.claudeUsage.ensure(signal) },
      fileExists: async (file) => {
        try {
          await access(file);
          return true;
        } catch {
          return false;
        }
      },
      readTextFile: h.readTextFile,
      homeDir: HOME,
      platform: process.platform,
      now: () => h.clock,
      sleep: () => Promise.resolve(),
    });
  Object.assign(h, { pipeline: newPipeline() });
  return h;
}

/** What `agy usage --json` prints, in the shape recorded from version 1.1. The numbers are made up. */
export function geminiUsage(own: Record<string, unknown> = {}): string {
  const bucket = (window: string, remaining_fraction: number, reset_time?: string): unknown => ({ id: `made-up-${window}`, name: "Limit remaining", window, remaining_fraction, ...(reset_time === undefined ? {} : { reset_time }) });
  return JSON.stringify({
    conversation_id: "made-up",
    status: "SUCCESS",
    response: "",
    num_turns: 0,
    usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
    command: {
      name: "usage",
      data: {
        description: "Made up",
        groups: [
          { name: "Gemini Models", buckets: [bucket("weekly", 0.7168, "2026-12-27T04:37:23Z"), bucket("5h", 1)] },
          { name: "Claude and GPT models", buckets: [bucket("weekly", 0.25, "2026-12-27T04:37:23Z")] },
        ],
      },
    },
    ...own,
  });
}

interface ClaudeUsageParts {
  readonly limits?: readonly unknown[] | null;
  /** The part about usage credits. Left out, the report says nothing about them. */
  readonly extra?: unknown;
  readonly cost?: Record<string, unknown>;
  readonly resultLine?: boolean;
}

/** The lines Claude Code prints for `/usage`, in the documented shape. The numbers are made up. */
export function claudeUsage({ limits, extra, cost = {}, resultLine = true }: ClaudeUsageParts = {}): string {
  const usual = [
    { kind: "session", group: "session", percent: 25, resets_at: "2026-12-24T09:00:00Z", scope: null, severity: "normal", is_active: true },
    { kind: "weekly_all", group: "weekly", percent: 50, resets_at: null, scope: null, severity: "normal", is_active: false },
  ];
  const lines: unknown[] = [
    { type: "system", subtype: "init", session_id: "made-up" },
    { type: "assistant", message: { content: [] }, usage_report: { rate_limits: { limits: limits === undefined ? usual : limits, extra_usage: extra } } },
  ];
  if (resultLine) lines.push({ type: "result", subtype: "success", is_error: false, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...cost });
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

/** The part of that report about usage credits. The amounts are made up. */
export const extraUsage = (is_enabled: unknown): Record<string, unknown> => ({ is_enabled, monthly_limit: 5000, used_credits: 1200, utilization: 24, currency: "USD" });

/** Asks the harness's Claude about the plan, as the app does. */
export function claudeUsageFor(h: Harness, engines: AccountMonitor, run: ConnectionsDeps["run"] = h.run): ClaudeUsage {
  return new ClaudeUsage({ db: h.db, run, claudeStart: h.claudeStart, folder: quotaCheckDir(h.dataDir), mayAsk: () => usesOwnPlan(engines, "claude-cli"), now: () => h.clock });
}

/** Stands in for the sign-in window. It only notes what it was asked to open, and starts nothing. */
export class FakeWindows {
  readonly opened: SignInWindowOptions[] = [];
  /** How a window ends that is told to close. */
  whenStopped: WindowEnd = "cancelled";
  /** Set to make a window take its time to close: it is gone when this resolves. */
  closing: Promise<void> = Promise.resolve();
  private finish: ((end: WindowEnd | Error) => void) | null = null;

  get isOpen(): boolean {
    return this.finish !== null;
  }

  readonly open = (options: SignInWindowOptions): SignInWindow => {
    if (this.finish !== null) throw new Error("A second window was opened.");
    this.opened.push(options);
    const done = new Promise<WindowEnd>((resolve, reject) => {
      this.finish = (end) => {
        this.finish = null;
        if (end instanceof Error) reject(end);
        else resolve(end);
      };
    });
    const cancel = (): void => {
      void this.closing.then(() => this.finish?.(this.whenStopped));
    };
    options.signal?.addEventListener("abort", cancel, { once: true });
    return { done, cancel };
  };

  /** Ends the open window, as the user or the time limit would. */
  end(how: WindowEnd | Error): void {
    if (this.finish === null) throw new Error("No window is open.");
    this.finish(how);
  }
}

export const APP_VERSION = "9.8.7";

/** The two connections on the harness's tools. A test that only needs a server to start leaves `own` out. */
export function connectionsFor(h: Harness, own: Partial<ConnectionsDeps> = {}): Connections {
  return new Connections({
    db: h.db,
    engines: h.engines,
    pipeline: h.pipeline,
    worker: { isRunning: () => false, whenIdle: () => Promise.resolve(true), kick: () => undefined },
    env: { PATH: "/bin" },
    claudeStart: h.claudeStart,
    claudeUsage: claudeUsageFor(h, own.engines ?? h.engines, own.run),
    findExecutable: h.findExecutable,
    run: h.run,
    openWindow: () => {
      throw new Error("This test expects no sign-in window.");
    },
    appVersion: APP_VERSION,
    now: () => h.clock,
    ...own,
  });
}

/** Stands in for the install window. It only notes what it was asked to open, and starts nothing. */
export class FakeInstallWindows {
  readonly opened: InstallWindowOptions[] = [];
  letGo = 0;
  /** Set to make the next window impossible to ask for. */
  refuse: Error | null = null;
  private finish: ((why?: Error) => void) | null = null;

  readonly open = (options: InstallWindowOptions): InstallWindow => {
    if (this.refuse !== null) throw this.refuse;
    if (this.finish !== null) throw new Error("A second window was opened.");
    this.opened.push(options);
    const done = new Promise<void>((resolve, reject) => {
      this.finish = (why) => {
        this.finish = null;
        if (why === undefined) resolve();
        else reject(why);
      };
    });
    return {
      done,
      letGo: () => {
        this.letGo += 1;
        this.finish?.();
      },
    };
  };

  /** The window is gone, or never came. How the install went is not known from it. */
  end(why?: Error): void {
    if (this.finish === null) throw new Error("No window is open.");
    this.finish(why);
  }
}

/** The install buttons on the harness's tools. A test that only needs a server to start leaves `own` out. */
export function installToolsFor(h: Harness, own: Partial<InstallToolsDeps> = {}): InstallTools {
  return new InstallTools({
    db: h.db,
    engines: h.engines,
    env: childEnv({}),
    findExecutable: h.findExecutable,
    findWinget: () => Promise.resolve(null),
    openWindow: () => {
      throw new Error("This test expects no install window.");
    },
    now: () => h.clock,
    ...own,
  });
}

/** The caption parts of the server, on the fonts that come with the app and the harness's tools. */
export function captionParts(h: Harness, fetchFile: Fetch = () => Promise.reject(new Error("This test expects no download."))): { fonts: FontStore; previews: CaptionPreviews } {
  const fonts = new FontStore({ builtIn: path.join(defaultRepoRoot(), "server", "fonts"), downloaded: path.join(h.dataDir, "fonts") }, fetchFile);
  return { fonts, previews: new CaptionPreviews({ run: h.run, findExecutable: h.findExecutable, fonts, tempDir: h.dataDir }) };
}
