import { mkdir, readdir } from "node:fs/promises";
import type { QuotaRow } from "@powsy/shared";
import { z } from "zod";
import type { ChildEnv, RunOptions, RunResult } from "../proc/run.js";
import { readTime } from "./toolTime.js";

/*
 * How much of each plan is left, as the official tools report it. Both commands were measured
 * at zero turns and zero tokens. That is checked again on every answer, because a later version
 * of a tool could treat the same words as a prompt. Only a name, a window, the share that is
 * left and the reset time are kept, and for Claude whether usage credits are on.
 */

export interface QuotaAnswer {
  /** Null when the tool reports nothing that can be read. */
  readonly rows: readonly QuotaRow[] | null;
  /** The check itself used some of the plan. The caller must not ask again. */
  readonly usedPlan: boolean;
}

/** Whether Claude can go on past the plan's limits, which costs extra. Unknown must never be shown as off. */
export type ExtraUsage = "on" | "off" | "unknown";

export interface ClaudeAnswer extends QuotaAnswer {
  readonly extraUsage: ExtraUsage;
}

const NOTHING: QuotaAnswer = { rows: null, usedPlan: false };
/** Claude could not be asked, or gave no answer that can be read. */
export const NO_CLAUDE_ANSWER: ClaudeAnswer = { ...NOTHING, extraUsage: "unknown" };
const MAX_ROWS = 20;

/** For the Bot log, after a check that wasn't free. */
export const costMessage = (name: string): string => `Asking ${name} how much quota is left used some of your plan, so Powsy won't ask again until it restarts.`;

/* ---------- Shared parts ---------- */

/** What every answer says about its own cost. Without it nothing shows that the check was free. */
const CostSchema = z.object({ num_turns: z.number(), usage: z.record(z.string(), z.unknown()) });

function usedPlan(cost: z.infer<typeof CostSchema>): boolean {
  if (cost.num_turns > 0) return true;
  return Object.entries(cost.usage).some(([name, value]) => name.endsWith("_tokens") && typeof value === "number" && value > 0);
}

/** Plan and model names are plain words. Anything that looks like an address or a link is not one. */
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,&()+-]*$/u;

function plainName(value: unknown, max: number): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= max && NAME.test(text) ? text : null;
}

/** "weekly_all" becomes "Weekly all". */
function words(id: string): string {
  const text = id.replaceAll("_", " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function row(name: string, window: string, remaining: number, resetsAt: unknown): QuotaRow {
  return { name, window, remaining: Math.min(1, Math.max(0, remaining)), resetsAt: readTime(resetsAt) };
}

const answer = (rows: readonly QuotaRow[]): QuotaAnswer => ({ rows: rows.length === 0 ? null : rows.slice(0, MAX_ROWS), usedPlan: false });

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null; // Not every line has to be JSON. What is needed is looked for below.
  }
}

/* ---------- Gemini ---------- */

const GeminiUsageSchema = CostSchema.extend({
  command: z.object({ data: z.object({ groups: z.array(z.object({ name: z.unknown(), buckets: z.array(z.unknown()) })) }) }),
});
const BucketSchema = z.object({ window: z.string(), remaining_fraction: z.number(), reset_time: z.unknown().optional() });

function geminiWindow(window: string): string {
  const hours = /^(\d{1,3})h$/.exec(window)?.[1];
  if (hours !== undefined) return `${hours} ${hours === "1" ? "hour" : "hours"}`;
  return plainName(words(window), 40) ?? "";
}

/** Reads `agy usage --json`. Each group of models has its own limits. */
export function parseGeminiUsage(text: string): QuotaAnswer {
  const json = parseLine(text);
  const cost = CostSchema.safeParse(json);
  if (!cost.success) return NOTHING;
  if (usedPlan(cost.data)) return { rows: null, usedPlan: true };
  const usage = GeminiUsageSchema.safeParse(json);
  if (!usage.success) return NOTHING;
  return answer(
    usage.data.command.data.groups.flatMap((group) =>
      group.buckets.flatMap((raw) => {
        const bucket = BucketSchema.safeParse(raw);
        if (!bucket.success) return [];
        const { window, remaining_fraction, reset_time } = bucket.data;
        return [row(plainName(group.name, 80) ?? "Gemini", geminiWindow(window), remaining_fraction, reset_time)];
      }),
    ),
  );
}

/* ---------- Claude ---------- */

const LimitSchema = z.object({
  kind: z.string(),
  /** The share that is used, 0 to 100. */
  percent: z.number(),
  resets_at: z.unknown().optional(),
  scope: z
    .object({ model: z.object({ display_name: z.unknown() }).nullish(), surface: z.object({ display_name: z.unknown() }).nullish() })
    .nullish()
    .catch(null),
});
const UsageReportSchema = z.object({
  usage_report: z.object({ rate_limits: z.object({ limits: z.array(z.unknown()) }) }),
});
/** Apart from the limits, so that a change in one part doesn't hide the other. */
const ExtraUsageSchema = z.object({
  usage_report: z.object({ rate_limits: z.object({ extra_usage: z.object({ is_enabled: z.boolean() }) }) }),
});
const ResultSchema = CostSchema.extend({ type: z.literal("result") });

function claudeRow(raw: unknown): QuotaRow[] {
  const limit = LimitSchema.safeParse(raw);
  if (!limit.success) return [];
  const { kind, percent, resets_at, scope } = limit.data;
  const make = (name: string, window: string): QuotaRow[] => [row(name, window, 1 - percent / 100, resets_at)];
  switch (kind) {
    case "session":
      return make("All models", "5 hours");
    case "weekly_all":
      return make("All models", "Weekly");
    case "weekly_scoped":
      return make(plainName(scope?.model?.display_name, 80) ?? plainName(scope?.surface?.display_name, 80) ?? "Some models", "Weekly");
    default: {
      // A limit this app doesn't know yet still counts, so it is shown under its own name.
      const name = plainName(words(kind), 80);
      return name === null ? [] : make(name, "");
    }
  }
}

function extraUsageIn(lines: readonly unknown[]): ExtraUsage {
  const said = lines.flatMap((line) => {
    const report = ExtraUsageSchema.safeParse(line);
    return report.success ? [report.data.usage_report.rate_limits.extra_usage.is_enabled] : [];
  });
  if (said.length === 0) return "unknown";
  return said.includes(true) ? "on" : "off";
}

/** Reads the lines that Claude Code prints for `/usage`. */
export function parseClaudeUsage(text: string): ClaudeAnswer {
  const lines = text.split("\n").map(parseLine);
  const results = lines.flatMap((line) => {
    const parsed = ResultSchema.safeParse(line);
    return parsed.success ? [parsed.data] : [];
  });
  if (results.length === 0) return NO_CLAUDE_ANSWER;
  if (results.some(usedPlan)) return { ...NO_CLAUDE_ANSWER, usedPlan: true };
  const extraUsage = extraUsageIn(lines);
  for (const line of lines) {
    const report = UsageReportSchema.safeParse(line);
    if (report.success) return { ...answer(report.data.usage_report.rate_limits.limits.flatMap(claudeRow)), extraUsage };
  }
  return { ...NOTHING, extraUsage };
}

/* ---------- Asking ---------- */

export const GEMINI_USAGE = ["usage", "--json"] as const;
export const CLAUDE_USAGE = ["-p", "/usage", "--output-format", "stream-json", "--verbose"] as const;
const MAX_OUTPUT = 1024 * 1024;

type Run = (command: string, options: RunOptions) => Promise<RunResult>;

async function ask<T extends QuotaAnswer>(run: Run, command: string, options: RunOptions, parse: (text: string) => T, nothing: T): Promise<T> {
  try {
    const res = await run(command, { ...options, maxOutputBytes: MAX_OUTPUT });
    return parse(res.stdout);
  } catch {
    return nothing; // It could not be started. The page says that nothing is reported.
  }
}

export function askGeminiQuota(run: Run, command: string, signal: AbortSignal): Promise<QuotaAnswer> {
  return ask(run, command, { args: GEMINI_USAGE, timeoutMs: 20_000, signal }, parseGeminiUsage, NOTHING);
}

/**
 * `folder` belongs to the app and stays empty. Claude Code reads settings and instructions from
 * the folder it is started in, so anything in there means it is not started.
 */
export async function askClaudeQuota(run: Run, start: { readonly command: string; readonly env: ChildEnv }, folder: string, signal: AbortSignal): Promise<ClaudeAnswer> {
  try {
    await mkdir(folder, { recursive: true });
    if ((await readdir(folder)).length > 0) return NO_CLAUDE_ANSWER;
  } catch {
    return NO_CLAUDE_ANSWER; // Without the folder it can't be asked safely.
  }
  return ask(run, start.command, { args: CLAUDE_USAGE, env: start.env, cwd: folder, timeoutMs: 30_000, signal }, parseClaudeUsage, NO_CLAUDE_ANSWER);
}
