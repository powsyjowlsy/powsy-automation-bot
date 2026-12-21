import { BotIdSchema, EngineReportSchema, LogLevelSchema, LogSourceSchema, type EngineReport } from "@powsy/shared";
import { z } from "zod";

export type { EngineCheck, EngineReport } from "@powsy/shared";

const LogEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  bot: LogSourceSchema,
  level: LogLevelSchema,
  message: z.string(),
  videoId: z.string().nullable(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;
const LogSchema = z.object({ entries: z.array(LogEntrySchema) });

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiError";
  }
}

async function getJson<T>(url: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: "application/json" }, ...(signal ? { signal } : {}) });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError("Can't reach the Powsy server. Is it still running?");
  }
  if (!res.ok) throw new ApiError(`The server answered ${res.status}.`);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) throw new ApiError("The server sent an unexpected answer.");
  return parsed.data;
}

/** cached: last result. refresh: run the checks again. deep: also send Antigravity one test prompt. */
export type EngineCheckMode = "cached" | "refresh" | "deep";

const ENGINE_QUERY: Record<EngineCheckMode, string> = { cached: "", refresh: "?refresh=1", deep: "?deep=1" };

export function fetchEngines(mode: EngineCheckMode, signal?: AbortSignal): Promise<EngineReport> {
  return getJson(`/api/engines${ENGINE_QUERY[mode]}`, EngineReportSchema, signal);
}

const BotSummarySchema = z.object({
  id: BotIdSchema,
  name: z.string(),
  summary: z.string(),
  usesEngine: z.boolean(),
  source: z.enum(["saved", "default"]),
  savedWasInvalid: z.boolean(),
});
export type BotSummary = z.infer<typeof BotSummarySchema>;
const BotsSchema = z.object({ bots: z.array(BotSummarySchema) });

export async function fetchBots(signal?: AbortSignal): Promise<BotSummary[]> {
  return (await getJson("/api/bots", BotsSchema, signal)).bots;
}

export async function fetchLog(limit: number, signal?: AbortSignal): Promise<LogEntry[]> {
  const data = await getJson(`/api/log?limit=${String(limit)}`, LogSchema, signal);
  return data.entries;
}
