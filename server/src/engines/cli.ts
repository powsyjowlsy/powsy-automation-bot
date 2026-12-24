import type { CliCallOutcome, EngineId } from "@powsy/shared";
import { z } from "zod";
import type { ChildEnv, RunOptions, RunResult } from "../proc/run.js";

/*
 * One-shot calls to the two subscription CLIs. Both are asked for JSON that matches
 * a JSON Schema, and the answer is checked again with zod before anyone uses it.
 *
 * claude -p (the user's Claude plan). Kept lean so each call costs ~9k input tokens instead of
 * loading the user's own hooks, MCP servers, skills and CLAUDE.md:
 *   --tools ""            no tools, unless the call must look at image files (Read)
 *   --strict-mcp-config   no MCP servers
 *   --disable-slash-commands, --no-session-persistence
 *   --setting-sources project, run from an empty app-owned folder: no user settings or hooks
 * Never --bare: it skips the subscription login.
 *
 * agy -p --no-server (the user's Google AI plan, experimental). --no-server stops agy attaching to
 * the Antigravity app's shared server, which hangs. agy loads every installed plugin
 * on each call (about 32k tokens) and has no per-call switch to stop that.
 */

export interface EngineRequest<T> {
  readonly engine: EngineId;
  readonly prompt: string;
  readonly schema: z.ZodType<T>;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
  readonly timeoutMs: number;
  readonly modelHint: string | null;
  /** Folder the CLI runs in. Files the prompt mentions must be inside it. */
  readonly cwd: string;
  /** Claude only: allow its Read tool, so it can look at image files in `cwd`. */
  readonly allowRead?: boolean;
  readonly signal?: AbortSignal;
}

export interface EngineUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export type EngineAttempt<T> =
  | { readonly ok: true; readonly value: T; readonly usage: EngineUsage; readonly durationMs: number }
  | {
      readonly ok: false;
      readonly outcome: Exclude<CliCallOutcome, "ok">;
      readonly message: string;
      /** The CLI did its work, but the answer has the wrong shape. */
      readonly answered: boolean;
      /** Worth trying again with the same request. Quota and sign-in problems are not. */
      readonly retryable: boolean;
      /** When the subscription quota resets, if the CLI said. */
      readonly resetAt: Date | null;
      readonly usage: EngineUsage;
      readonly durationMs: number;
    };

/** The program to start. A `ClaudeStart` fits; Claude can't be started without its variables. */
export interface ToolStart {
  readonly command: string;
  readonly env?: ChildEnv;
}

export interface EngineRunDeps {
  readonly run: (command: string, options: RunOptions) => Promise<RunResult>;
  readonly now: () => Date;
}

/** Windows caps a whole command line near 32k characters; agy takes its prompt as an argument. */
export const MAX_AGY_PROMPT_CHARS = 24_000;
export const MAX_CLAUDE_PROMPT_CHARS = 100_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export function claudeArgs(req: Pick<EngineRequest<unknown>, "jsonSchema" | "modelHint" | "allowRead">): string[] {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(req.jsonSchema),
    "--tools",
    req.allowRead === true ? "Read" : "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--setting-sources",
    "project",
  ];
  if (req.modelHint !== null) args.push("--model", req.modelHint);
  return args;
}

export function agyArgs(req: Pick<EngineRequest<unknown>, "prompt" | "jsonSchema" | "modelHint" | "timeoutMs">): string[] {
  // agy's own limit sits a few seconds inside ours, so it can report a timeout itself.
  const printTimeoutSec = Math.max(10, Math.floor(req.timeoutMs / 1000) - 5);
  const args = [
    "-p",
    req.prompt,
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(req.jsonSchema),
    "--no-server",
    "--disable-slash-commands",
    "--print-timeout",
    `${printTimeoutSec}s`,
  ];
  if (req.modelHint !== null) args.push("--model", req.modelHint);
  return args;
}

const TokenCount = z.number().int().nonnegative().optional();

const ClaudeOutputSchema = z
  .object({
    type: z.literal("result"),
    subtype: z.string(),
    is_error: z.boolean(),
    result: z.string().optional(),
    structured_output: z.unknown().optional(),
    api_error_status: z.union([z.number(), z.string()]).nullable().optional(),
    usage: z
      .object({
        input_tokens: TokenCount,
        output_tokens: TokenCount,
        cache_creation_input_tokens: TokenCount,
        cache_read_input_tokens: TokenCount,
      })
      .loose()
      .optional(),
  })
  .loose();

const AgyOutputSchema = z
  .object({
    status: z.string(),
    response: z.string().nullable().optional(),
    structured_output: z.unknown().optional(),
    error: z.unknown().optional(),
    usage: z
      .object({ input_tokens: TokenCount, output_tokens: TokenCount, cache_read_tokens: TokenCount })
      .loose()
      .optional(),
  })
  .loose();

/** The message of every call that found nobody signed in. */
export const NOT_SIGNED_IN = "The CLI is not signed in.";

const AUTH_RE =
  /not (?:logged|signed) in|please run \/login|log ?in (?:again|expired)|sign ?in again|invalid api key|unauthori[sz]ed|failed to authenticate|authentication (?:failed|error|required)|\b401\b/i;
const QUOTA_RE = /usage limit|limit reached|hit your limit|quota|rate.?limit|resource.?exhausted|too many requests|\b429\b/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LINK_RE = /https?:\/\/[^\s"'<>]+/gi;

/** Short, single-line and without email addresses or links, for logs and the call ledger. */
export function tidyMessage(text: string): string {
  const clean = text.replace(LINK_RE, "[link]").replace(EMAIL_RE, "[email]").replace(/\s+/g, " ").trim();
  return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
}

/** Claude prints "usage limit reached|<unix seconds>" when the plan's quota runs out. */
export function parseResetAt(text: string, now: Date): Date | null {
  const m = /\|(\d{10})\b/.exec(text);
  if (m?.[1] === undefined) return null;
  const at = new Date(Number(m[1]) * 1000);
  // Ignore nonsense: only a reset within the next 8 days is believable.
  const ms = at.getTime() - now.getTime();
  return ms > 0 && ms < 8 * 24 * 3600 * 1000 ? at : null;
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function sum(...values: (number | undefined)[]): number | null {
  const present = values.filter((v): v is number => v !== undefined);
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0);
}

interface Parsed {
  readonly succeeded: boolean;
  readonly structured: unknown;
  readonly errorText: string;
  /** The service's own error number, such as 529. */
  readonly errorStatus: number | null;
  readonly usage: EngineUsage;
}

function parseOutput(engine: EngineId, stdout: string): Parsed | null {
  const json = parseJson(stdout.trim());
  if (engine === "claude-cli") {
    const out = ClaudeOutputSchema.safeParse(json);
    if (!out.success) return null;
    const d = out.data;
    return {
      succeeded: !d.is_error && d.subtype === "success",
      structured: d.structured_output,
      errorText: `${d.subtype} ${d.result ?? ""} ${d.api_error_status ?? ""}`,
      errorStatus: typeof d.api_error_status === "number" ? d.api_error_status : null,
      usage: {
        inputTokens: sum(d.usage?.input_tokens, d.usage?.cache_creation_input_tokens, d.usage?.cache_read_input_tokens),
        outputTokens: d.usage?.output_tokens ?? null,
      },
    };
  }
  const out = AgyOutputSchema.safeParse(json);
  if (!out.success) return null;
  const d = out.data;
  const hasError = d.error !== undefined && d.error !== null && errorText(d.error).length > 0;
  return {
    succeeded: d.status.toUpperCase() === "SUCCESS" && !hasError,
    // Some agy versions may leave structured_output out and put the JSON in response.
    structured: d.structured_output ?? (typeof d.response === "string" ? parseJson(d.response) : undefined),
    errorText: `${d.status} ${errorText(d.error)}`,
    errorStatus: null,
    usage: {
      inputTokens: sum(d.usage?.input_tokens, d.usage?.cache_read_tokens),
      outputTokens: d.usage?.output_tokens ?? null,
    },
  };
}

/** Runs one call. Never throws for CLI problems; they come back as a failed attempt. */
export async function callEngineOnce<T>(deps: EngineRunDeps, tool: ToolStart, req: EngineRequest<T>): Promise<EngineAttempt<T>> {
  const started = deps.now().getTime();
  const elapsed = (): number => Math.max(0, deps.now().getTime() - started);
  const noUsage: EngineUsage = { inputTokens: null, outputTokens: null };
  const fail = (
    outcome: Exclude<CliCallOutcome, "ok">,
    message: string,
    retryable: boolean,
    usage: EngineUsage = noUsage,
    resetAt: Date | null = null,
  ): Exclude<EngineAttempt<T>, { ok: true }> => ({ ok: false, outcome, message: tidyMessage(message), answered: false, retryable, resetAt, usage, durationMs: elapsed() });

  const limit = req.engine === "claude-cli" ? MAX_CLAUDE_PROMPT_CHARS : MAX_AGY_PROMPT_CHARS;
  if (req.prompt.length > limit) return fail("failed", `The prompt is ${req.prompt.length} characters; the limit is ${limit}.`, false);

  let res: RunResult;
  try {
    res = await deps.run(tool.command, {
      args: req.engine === "claude-cli" ? claudeArgs(req) : agyArgs(req),
      cwd: req.cwd,
      timeoutMs: req.timeoutMs,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      stdin: req.engine === "claude-cli" ? req.prompt : "",
      ...(tool.env ? { env: tool.env } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
    });
  } catch (err) {
    return fail("failed", err instanceof Error ? err.message : "The CLI could not be started.", false);
  }

  if (res.aborted) return fail("failed", "Stopped because the app is shutting down.", true);
  if (res.timedOut) return fail("timeout", `No answer within ${Math.round(req.timeoutMs / 1000)} seconds.`, true);

  const parsed = parseOutput(req.engine, res.stdout);
  const problemText = `${parsed?.errorText ?? ""} ${res.stderr} ${parsed === null ? res.stdout.slice(0, 2000) : ""}`;

  if (parsed === null || !parsed.succeeded || res.exitCode !== 0) {
    const usage = parsed?.usage ?? noUsage;
    const exitCode = `exit code ${res.exitCode ?? "none"}`;
    // Never the CLI's own words: they can hold a name, a sign-in link or a code, and these messages are stored.
    if (AUTH_RE.test(problemText)) return fail("auth", NOT_SIGNED_IN, false, usage);
    if (QUOTA_RE.test(problemText)) return fail("quota", "The usage limit is reached.", false, usage, parseResetAt(problemText, deps.now()));
    if (parsed === null) {
      return res.stdout.trim().length === 0
        ? fail("failed", `The CLI ended without an answer (${exitCode}).`, true)
        : fail("bad-output", "The CLI's output was not the JSON it should print.", true);
    }
    return fail("failed", `The CLI reported an error (${parsed.errorStatus === null ? "" : `status ${parsed.errorStatus}, `}${exitCode}).`, true, usage);
  }

  const value = req.schema.safeParse(parsed.structured);
  if (!value.success) {
    const first = value.error.issues[0];
    const message = `The answer did not match the expected shape (${first?.path.join(".") ?? ""}: ${first?.message ?? "invalid"}).`;
    return { ...fail("bad-output", message, true, parsed.usage), answered: true };
  }
  return { ok: true, value: value.data, usage: parsed.usage, durationMs: elapsed() };
}
