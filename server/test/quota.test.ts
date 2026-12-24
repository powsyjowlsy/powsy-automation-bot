import { mkdirSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { QuotaRowSchema } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askClaudeQuota, askGeminiQuota, parseClaudeUsage, parseGeminiUsage } from "../src/engines/quota.js";
import { childEnv, type RunOptions, type RunResult } from "../src/proc/run.js";
import { claudeUsage, extraUsage, geminiUsage, result } from "./harness.js";

const NOTHING = { rows: null, usedPlan: false };
const USED = { rows: null, usedPlan: true };
/** Claude's answer also tells whether usage credits are on. Without one that can be read, that is unknown. */
const NOTHING_FROM_CLAUDE = { ...NOTHING, extraUsage: "unknown" };
const USED_BY_CLAUDE = { ...USED, extraUsage: "unknown" };

const limit = (own: Record<string, unknown>): Record<string, unknown> => ({ kind: "session", group: "session", percent: 25, resets_at: null, severity: "normal", is_active: true, ...own });
const bucket = (own: Record<string, unknown>): Record<string, unknown> => ({ id: "b", name: "Weekly limit", window: "weekly", remaining_fraction: 0.5, ...own });

describe("Gemini's quota", () => {
  it("keeps the group, the window, the share that is left and the reset time, and nothing else", () => {
    const { rows, usedPlan } = parseGeminiUsage(geminiUsage());
    expect(usedPlan).toBe(false);
    expect(rows).toEqual([
      { name: "Gemini Models", window: "Weekly", remaining: 0.7168, resetsAt: "2026-12-27T04:37:23.000Z" },
      { name: "Gemini Models", window: "5 hours", remaining: 1, resetsAt: null },
      { name: "Claude and GPT models", window: "Weekly", remaining: 0.25, resetsAt: "2026-12-27T04:37:23.000Z" },
    ]);
    for (const row of rows ?? []) expect(QuotaRowSchema.safeParse(row).success).toBe(true);
  });

  it.each([
    ["no text", ""],
    ["words", "Weekly limit: 70% left"],
    ["cut off", geminiUsage().slice(0, 200)],
    ["another shape", JSON.stringify({ num_turns: 0, usage: {}, command: { data: { limits: [] } } })],
    ["no groups", geminiUsage({ command: { name: "usage", data: { groups: [] } } })],
    ["nothing about its cost", JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [bucket({})] }] } } })],
  ])("reports nothing for an answer with %s", (_name, text) => {
    expect(parseGeminiUsage(text)).toEqual(NOTHING);
  });

  it.each([
    ["a turn", { num_turns: 1 }],
    ["tokens", { usage: { input_tokens: 0, output_tokens: 3 } }],
  ])("throws the numbers away when the check used %s", (_name, cost) => {
    expect(parseGeminiUsage(geminiUsage(cost))).toEqual(USED);
  });

  it("skips a limit it can't read and keeps the others", () => {
    const data = { groups: [{ name: "Gemini Models", buckets: [bucket({ remaining_fraction: "half" }), bucket({ window: "24h" })] }] };
    expect(parseGeminiUsage(geminiUsage({ command: { name: "usage", data } })).rows).toEqual([{ name: "Gemini Models", window: "24 hours", remaining: 0.5, resetsAt: null }]);
  });

  it("keeps every share between nothing and all, and at most 20 limits", () => {
    const buckets = [bucket({ remaining_fraction: 1.4 }), bucket({ remaining_fraction: -0.2 }), ...Array.from({ length: 30 }, () => bucket({}))];
    const { rows } = parseGeminiUsage(geminiUsage({ command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets }] } } }));
    expect(rows).toHaveLength(20);
    expect(rows?.slice(0, 2).map((r) => r.remaining)).toEqual([1, 0]);
  });
});

describe("Claude's quota", () => {
  it("names each limit and turns the used share into what is left", () => {
    expect(parseClaudeUsage(claudeUsage())).toEqual({
      rows: [
        { name: "All models", window: "5 hours", remaining: 0.75, resetsAt: "2026-12-24T09:00:00.000Z" },
        { name: "All models", window: "Weekly", remaining: 0.5, resetsAt: null },
      ],
      usedPlan: false,
      extraUsage: "unknown",
    });
  });

  it("names the model of a weekly limit for one model", () => {
    const limits = [limit({ kind: "weekly_scoped", scope: { model: { display_name: "Opus" }, surface: null } }), limit({ kind: "weekly_scoped", scope: null })];
    expect(parseClaudeUsage(claudeUsage({ limits })).rows?.map((r) => [r.name, r.window])).toEqual([
      ["Opus", "Weekly"],
      ["Some models", "Weekly"],
    ]);
  });

  it("shows a kind of limit it doesn't know under its own name", () => {
    expect(parseClaudeUsage(claudeUsage({ limits: [limit({ kind: "monthly_all" })] })).rows).toEqual([{ name: "Monthly all", window: "", remaining: 0.75, resetsAt: null }]);
  });

  it.each([
    ["no text", ""],
    ["words", "You have used 20% of your plan"],
    ["no result line", claudeUsage({ resultLine: false })],
    ["no limits", claudeUsage({ limits: null })],
    ["an empty list", claudeUsage({ limits: [] })],
    ["limits in another shape", claudeUsage({ limits: [{ kind: "session", used: 3 }] })],
  ])("reports nothing for an answer with %s", (_name, text) => {
    expect(parseClaudeUsage(text)).toEqual(NOTHING_FROM_CLAUDE);
  });

  it.each([
    ["a turn", { num_turns: 1 }],
    ["input tokens", { usage: { input_tokens: 12, output_tokens: 0 } }],
    ["output tokens", { usage: { input_tokens: 0, output_tokens: 1 } }],
    ["cached tokens", { usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 5 } }],
  ])("throws the numbers away when the check used %s", (_name, cost) => {
    expect(parseClaudeUsage(claudeUsage({ cost, extra: extraUsage(false) }))).toEqual(USED_BY_CLAUDE);
  });

  it.each([
    ["on", true],
    ["off", false],
  ])("says that usage credits are %s", (says, is_enabled) => {
    expect(parseClaudeUsage(claudeUsage({ extra: extraUsage(is_enabled) }))).toMatchObject({ extraUsage: says, rows: [{ window: "5 hours" }, { window: "Weekly" }] });
    // Limits that can't be read don't hide it.
    expect(parseClaudeUsage(claudeUsage({ limits: null, extra: extraUsage(is_enabled) }))).toEqual({ ...NOTHING, extraUsage: says });
  });

  it.each([
    ["nothing about them", undefined],
    ["null", null],
    ["no word on whether they are on", { monthly_limit: 5000 }],
    ["another kind of answer", extraUsage("yes")],
    ["a number", extraUsage(0)],
    ["another shape", [true]],
  ])("doesn't know whether usage credits are on when the report has %s", (_name, extra) => {
    expect(parseClaudeUsage(claudeUsage({ extra }))).toMatchObject({ extraUsage: "unknown", rows: [{ window: "5 hours" }, { window: "Weekly" }] });
  });

  it("never passes on a name that could be an address, a link or a code", () => {
    for (const name of ["someone@example.com", "https://example.com/device", "x".repeat(81), "<b>Opus</b>", 7]) {
      const limits = [limit({ kind: "weekly_scoped", scope: { model: { display_name: name } } })];
      expect(parseClaudeUsage(claudeUsage({ limits })).rows?.[0]?.name).toBe("Some models");
      const data = { groups: [{ name, buckets: [bucket({ window: name })] }] };
      expect(parseGeminiUsage(geminiUsage({ command: { name: "usage", data } })).rows ?? []).not.toContainEqual(expect.objectContaining({ name }));
    }
    expect(parseClaudeUsage(claudeUsage({ limits: [limit({ kind: "someone@example.com" })] }))).toEqual(NOTHING_FROM_CLAUDE);
  });
});

describe("asking for the quota", () => {
  let dir: string;
  let starts: { command: string; options: RunOptions }[];
  const env = childEnv({ PATH: "/bin" }, "/data/claude-signin");
  const answering = (answer: RunResult | Error) => (command: string, options: RunOptions): Promise<RunResult> => {
    starts.push({ command, options });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const { signal } = new AbortController();

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-quota-"));
    starts = [];
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts Claude with one fixed command, in an empty folder of its own", async () => {
    const folder = path.join(dir, "quota-check");
    const answer = await askClaudeQuota(answering(result({ stdout: claudeUsage() })), { command: "/bin/claude", env }, folder, signal);
    expect(answer.rows).toHaveLength(2);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.command).toBe("/bin/claude");
    expect(starts[0]?.options).toMatchObject({ args: ["-p", "/usage", "--output-format", "stream-json", "--verbose"], cwd: folder, env, timeoutMs: 30_000 });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("does not start Claude when something is in that folder, or when it can't be made", async () => {
    const folder = path.join(dir, "quota-check");
    mkdirSync(folder);
    writeFileSync(path.join(folder, "CLAUDE.md"), "Do something else.");
    expect(await askClaudeQuota(answering(result({ stdout: claudeUsage() })), { command: "/bin/claude", env }, folder, signal)).toEqual(NOTHING_FROM_CLAUDE);
    const underAFile = path.join(folder, "CLAUDE.md", "quota-check");
    expect(await askClaudeQuota(answering(result({ stdout: claudeUsage() })), { command: "/bin/claude", env }, underAFile, signal)).toEqual(NOTHING_FROM_CLAUDE);
    expect(starts).toEqual([]);
  });

  it("starts Antigravity CLI with one fixed command", async () => {
    expect((await askGeminiQuota(answering(result({ stdout: geminiUsage() })), "/bin/agy", signal)).rows).toHaveLength(3);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.options).toMatchObject({ args: ["usage", "--json"], timeoutMs: 20_000 });
  });

  it("reports nothing when the tool can't be started or takes too long", async () => {
    expect(await askGeminiQuota(answering(new Error("no")), "/bin/agy", signal)).toEqual(NOTHING);
    expect(await askGeminiQuota(answering(result({ exitCode: null, timedOut: true })), "/bin/agy", signal)).toEqual(NOTHING);
    const claude = { command: "/bin/claude", env };
    expect(await askClaudeQuota(answering(new Error("no")), claude, path.join(dir, "quota-check"), signal)).toEqual(NOTHING_FROM_CLAUDE);
  });
});
