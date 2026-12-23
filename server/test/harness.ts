import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EngineReport } from "@powsy/shared";
import { claudeSignInDir } from "../src/config.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { MIGRATIONS, runMigrations, type Migration } from "../src/db/migrations.js";
import { agyConfigPath, agySettingsPath } from "../src/engines/agyConfig.js";
import { createClaudeStarter, type ClaudeStarter } from "../src/engines/claudeStart.js";
import type { EngineMonitor } from "../src/engines/detect.js";
import { Pipeline } from "../src/pipeline/orchestrator.js";
import type { RunOptions, RunResult } from "../src/proc/run.js";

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
  readonly db: Db;
  readonly dataDir: string;
  readonly calls: Call[];
  readonly pipeline: Pipeline;
  readonly engines: EngineMonitor;
  clock: Date;
  report: EngineReport;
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

/** `migrations` can stop short of the newest, to stand in for a database an older version left. */
export function createHarness(migrations: readonly Migration[] = MIGRATIONS): Harness {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "powsy-test-"));
  const db = openDatabase(":memory:");
  runMigrations(db, migrations);
  const calls: Call[] = [];
  const claudeFolder = claudeSignInDir(dataDir);
  const findExecutable = (name: string): Promise<string | null> => Promise.resolve(`/bin/${name}`);

  const h: Harness = {
    db,
    dataDir,
    calls,
    clock: new Date("2026-12-21T02:00:00.000Z"), // 10:00 in Manila, a Monday
    report: readyReport(true),
    agyConfig: JSON.stringify({ userSettings: { useAiCredits: false } }),
    agySettings: null,
    probe: () => result({ stdout: PROBE_MP4 }),
    ffmpeg: () => null,
    claude: () => claudeOk(captionsFor(["tiktok"])),
    agy: () => agyOk(UNDERSTOOD),
    review: (call) => reviewOk(call, REVIEW_PASS),
    cleanup: () => {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
      // A refused start can be hidden by a fallback, so it is checked again here.
      if (calls.some((c) => c.command === "/bin/claude" && c.claudeFolder !== claudeFolder)) throw new Error(WRONG_FOLDER);
    },
    run: (command, options) => {
      const call: Call = { command, args: options.args, cwd: options.cwd, stdin: options.stdin, claudeFolder: options.env?.["CLAUDE_CONFIG_DIR"] };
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
      latest: () => h.report,
      run: () => Promise.resolve(h.report),
    },
    pipeline: undefined as unknown as Pipeline,
  };

  const pipeline = new Pipeline({
    db,
    dataDir,
    engines: h.engines,
    run: h.run,
    findExecutable: h.findExecutable,
    claudeStart: h.claudeStart,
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
  (h as { pipeline: Pipeline }).pipeline = pipeline;
  return h;
}
