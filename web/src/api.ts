import { z } from "zod";

const CheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["ok", "warn", "fail"]),
  detail: z.string(),
  fix: z.string().nullable(),
});
export type Check = z.infer<typeof CheckSchema>;

const StatusSchema = z.object({
  checkedAt: z.string(),
  ready: z.boolean(),
  checks: z.array(CheckSchema),
});
export type StatusReport = z.infer<typeof StatusSchema>;

const LogEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  bot: z.string(),
  level: z.enum(["info", "warn", "error"]),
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

export function fetchStatus(refresh: boolean, signal?: AbortSignal): Promise<StatusReport> {
  return getJson(`/api/status${refresh ? "?refresh=1" : ""}`, StatusSchema, signal);
}

export async function fetchLog(limit: number, signal?: AbortSignal): Promise<LogEntry[]> {
  const data = await getJson(`/api/log?limit=${String(limit)}`, LogSchema, signal);
  return data.entries;
}
