import {
  AppSettingsSchema,
  BOT_REGISTRY,
  BatchSchema,
  BotIdSchema,
  ClaudeHandoffPayloadSchema,
  ConnectionsReportSchema,
  EngineReportSchema,
  FontListSchema,
  LogLevelSchema,
  LogSourceSchema,
  PlatformSchema,
  PostStatusSchema,
  ToolsReportSchema,
  TranscriptSchema,
  VideoAssetSchema,
  VideoEditSchema,
  VideoEditSummarySchema,
  VisibilitySchema,
  type AppSettings,
  type Batch,
  type BotId,
  type BotParamsMap,
  type CaptionFont,
  type CaptionPreviewRequest,
  type ClaudeHandoffPayload,
  type ConnectionsReport,
  type EngineId,
  type EngineReport,
  type ToolId,
  type ToolsReport,
} from "@powsy/shared";
import { z } from "zod";
import type { Issue } from "./lib/issues";
import { describeUploadFailure } from "./lib/uploadErrors";

export type { EngineCheck, EngineReport } from "@powsy/shared";

/*
 * Every call to the local server goes through here. Answers are parsed with the
 * shared schemas, or with the client-only shapes below where the server sends rows
 * that shared/ has no schema for (see vault/Contracts/phase3-client-api.md).
 */

/* ---------- Client-only response shapes ---------- */

const SessionSchema = z.object({ app: z.string(), token: z.string().min(1) });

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

export interface LoadedSettings<K extends BotId> {
  readonly bot: K;
  readonly params: BotParamsMap[K];
  readonly source: "saved" | "default";
  readonly savedWasInvalid: boolean;
  readonly updatedAt: string | null;
}

function loadedSettingsSchema<K extends BotId>(id: K): z.ZodType<LoadedSettings<K>> {
  return z.object({
    bot: z.literal(id),
    params: BOT_REGISTRY[id].schema,
    source: z.enum(["saved", "default"]),
    savedWasInvalid: z.boolean(),
    updatedAt: z.string().nullable(),
  });
}

/** A video row as the server stores it: VideoAsset, the creator's note and its newest edit. */
export const StoredVideoSchema = VideoAssetSchema.extend({ note: z.string().nullable(), edit: VideoEditSummarySchema.nullable() });
export type StoredVideo = z.infer<typeof StoredVideoSchema>;
const VideosSchema = z.object({ videos: z.array(StoredVideoSchema) });

export const StoredCaptionSchema = z.object({
  videoId: z.string(),
  platform: PlatformSchema,
  caption: z.string(),
  hashtags: z.array(z.string()),
});
export type StoredCaption = z.infer<typeof StoredCaptionSchema>;

/** The server's post row, as `GET /api/videos/:id` sends it. */
export const StoredPostSchema = z.object({
  id: z.string(),
  videoId: z.string(),
  platform: PlatformSchema,
  scheduledAtUtc: z.string().nullable(),
  status: PostStatusSchema,
  timezone: z.string().nullable(),
  localLabel: z.string().nullable(),
  visibility: VisibilitySchema.nullable(),
  batchId: z.string().nullable(),
});
export type StoredPost = z.infer<typeof StoredPostSchema>;

export const VideoDetailSchema = z.object({
  video: StoredVideoSchema,
  transcript: TranscriptSchema.nullable(),
  captions: z.array(StoredCaptionSchema),
  posts: z.array(StoredPostSchema),
  /** Newest first. */
  edits: z.array(VideoEditSchema),
});
export type VideoDetail = z.infer<typeof VideoDetailSchema>;

const NoteSchema = z.object({ note: z.string().nullable() });
const BatchesSchema = z.object({ batches: z.array(BatchSchema) });
const HandedSchema = z.object({ handed: z.number().int().nonnegative() });

const ApiErrorBodySchema = z.object({
  error: z.string(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  videoId: z.string().optional(),
});

/* ---------- Errors ---------- */

export const UNREACHABLE_MESSAGE = "Can't reach the Powsy server. Is it still running?";
export const BAD_ANSWER_MESSAGE = "The server sent an unexpected answer.";

export class ApiError extends Error {
  /** HTTP status; 0 when no answer came back. */
  readonly status: number;
  readonly issues: readonly Issue[] | undefined;
  readonly videoId: string | undefined;

  constructor(message: string, status: number, extra: { issues?: readonly Issue[]; videoId?: string } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = extra.issues;
    this.videoId = extra.videoId;
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function errorFromBody(status: number, body: unknown): ApiError {
  const parsed = ApiErrorBodySchema.safeParse(body);
  if (!parsed.success) return new ApiError(`The server answered ${String(status)}.`, status);
  const { error, issues, videoId } = parsed.data;
  return new ApiError(error, status, { ...(issues ? { issues } : {}), ...(videoId !== undefined ? { videoId } : {}) });
}

/** A 403 from the guard about the token (not about Origin): worth one fresh token. */
function isTokenRefusal(err: ApiError): boolean {
  return err.status === 403 && /session token/i.test(err.message);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/* ---------- Client ---------- */

export interface XhrLike {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: Blob): void;
  readonly status: number;
  readonly responseText: string;
  readonly upload: { onprogress: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  ontimeout: (() => void) | null;
}

export interface ApiDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly createXhr: () => XhrLike;
}

/** cached: last result. refresh: run the checks again. deep: also send Antigravity one test prompt. */
export type EngineCheckMode = "cached" | "refresh" | "deep";

export type UploadProgress = (fraction: number) => void;

/** What a button on an account's card asks the server to do. */
export type ConnectionAction = "sign-in" | "cancel" | "disconnect" | "switch";

export type FontAction = "download" | "remove";

export function createApi(deps: ApiDeps) {
  let tokenPromise: Promise<string> | null = null;

  async function send(url: string, init: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await deps.fetch(url, init);
    } catch (err) {
      if (isAbort(err)) throw err;
      throw new ApiError(UNREACHABLE_MESSAGE, 0);
    }
    const text = await res.text().catch(() => "");
    const body = text.length > 0 ? parseJson(text) : undefined;
    if (!res.ok) throw errorFromBody(res.status, body);
    return body;
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown, status = 200): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new ApiError(BAD_ANSWER_MESSAGE, status);
    return parsed.data;
  }

  async function getJson<T>(url: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const body = await send(url, { headers: { Accept: "application/json" }, ...(signal ? { signal } : {}) });
    return parse(schema, body);
  }

  /** The session token, fetched once per page (and again after a token refusal). */
  function token(): Promise<string> {
    if (tokenPromise === null) {
      const pending = getJson("/api/session", SessionSchema).then((s) => s.token);
      // A failed fetch must not stick: the next write tries again.
      pending.catch(() => {
        if (tokenPromise === pending) tokenPromise = null;
      });
      tokenPromise = pending;
    }
    return tokenPromise;
  }

  /** Runs a write with the token; on a token refusal, fetches a new token once and retries once. */
  async function withToken<T>(attempt: (token: string) => Promise<T>): Promise<T> {
    const first = await token();
    try {
      return await attempt(first);
    } catch (err) {
      if (!(err instanceof ApiError) || !isTokenRefusal(err)) throw err;
      tokenPromise = null;
      return attempt(await token());
    }
  }

  async function write<T>(method: "POST" | "PUT", url: string, payload: unknown, schema: z.ZodType<T>): Promise<T> {
    return withToken(async (t) => {
      const body = await send(url, {
        method,
        headers: { Accept: "application/json", "Content-Type": "application/json", "x-powsy-token": t },
        body: JSON.stringify(payload),
      });
      return parse(schema, body);
    });
  }

  /** For an answer that is a file. Its errors are still JSON. */
  async function writeForFile(url: string, payload: unknown, signal: AbortSignal): Promise<Blob> {
    return withToken(async (t) => {
      try {
        const res = await deps.fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-powsy-token": t },
          body: JSON.stringify(payload),
          signal,
        });
        if (!res.ok) throw errorFromBody(res.status, parseJson(await res.text()));
        return await res.blob();
      } catch (err) {
        if (isAbort(err) || err instanceof ApiError) throw err;
        throw new ApiError(UNREACHABLE_MESSAGE, 0);
      }
    });
  }

  function uploadOnce(file: File, t: string, onProgress: UploadProgress): Promise<StoredVideo> {
    return new Promise<StoredVideo>((resolve, reject) => {
      const xhr = deps.createXhr();
      xhr.open("POST", `/api/videos?name=${encodeURIComponent(file.name)}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader("x-powsy-token", t);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total));
      };
      const noAnswer = (): void => {
        reject(new ApiError(describeUploadFailure(0, null), 0));
      };
      xhr.onerror = noAnswer;
      xhr.onabort = noAnswer;
      xhr.ontimeout = noAnswer;
      xhr.onload = () => {
        const body = parseJson(xhr.responseText);
        if (xhr.status === 0) {
          noAnswer();
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          const parsedErr = ApiErrorBodySchema.safeParse(body);
          const server = parsedErr.success ? parsedErr.data : null;
          reject(
            new ApiError(describeUploadFailure(xhr.status, server?.error ?? null), xhr.status, {
              ...(server?.issues ? { issues: server.issues } : {}),
              ...(server?.videoId !== undefined ? { videoId: server.videoId } : {}),
            }),
          );
          return;
        }
        const parsed = StoredVideoSchema.safeParse(body);
        if (!parsed.success) {
          reject(new ApiError(BAD_ANSWER_MESSAGE, xhr.status));
          return;
        }
        onProgress(1);
        resolve(parsed.data);
      };
      xhr.send(file);
    });
  }

  return {
    /** Reading the last report is a GET; running the checks again is a write, with the token. */
    fetchEngines: (mode: EngineCheckMode, signal?: AbortSignal): Promise<EngineReport> => {
      if (mode === "cached") return getJson("/api/engines", EngineReportSchema, signal);
      return write("POST", "/api/engines/check", { deep: mode === "deep" }, EngineReportSchema);
    },

    /** The last known state of both accounts. Starts no program on the server. */
    fetchConnections: (signal?: AbortSignal): Promise<ConnectionsReport> => {
      return getJson("/api/connections", ConnectionsReportSchema, signal);
    },

    /** Asks both tools again, and how much quota is left. */
    refreshConnections: (): Promise<ConnectionsReport> => {
      return write("POST", "/api/connections/refresh", {}, ConnectionsReportSchema);
    },

    changeConnection: (engine: EngineId, action: ConnectionAction): Promise<ConnectionsReport> => {
      return write("POST", `/api/connections/${engine}/${action}`, {}, ConnectionsReportSchema);
    },

    /** What can be installed from here, and the install that is going on. Starts no program on the server. */
    fetchTools: (signal?: AbortSignal): Promise<ToolsReport> => {
      return getJson("/api/tools", ToolsReportSchema, signal);
    },

    /** Opens the install window. Answers while the install is still going on. */
    installTool: (tool: ToolId): Promise<ToolsReport> => {
      return write("POST", `/api/tools/${tool}/install`, {}, ToolsReportSchema);
    },

    /** Resume after a pause. */
    releaseHold: (): Promise<ConnectionsReport> => {
      return write("POST", "/api/hold/release", {}, ConnectionsReportSchema);
    },

    fetchBots: async (signal?: AbortSignal): Promise<BotSummary[]> => {
      return (await getJson("/api/bots", BotsSchema, signal)).bots;
    },

    fetchBotSettings: <K extends BotId>(id: K, signal?: AbortSignal): Promise<LoadedSettings<K>> => {
      return getJson(`/api/bots/${id}/settings`, loadedSettingsSchema(id), signal);
    },

    saveBotSettings: <K extends BotId>(id: K, params: BotParamsMap[K]): Promise<LoadedSettings<K>> => {
      return write("PUT", `/api/bots/${id}/settings`, params, loadedSettingsSchema(id));
    },

    fetchAppSettings: (signal?: AbortSignal): Promise<AppSettings> => {
      return getJson("/api/app-settings", AppSettingsSchema, signal);
    },

    saveAppSettings: (settings: AppSettings): Promise<AppSettings> => {
      return write("PUT", "/api/app-settings", settings, AppSettingsSchema);
    },

    /** Every font captions can use, with the ones that come with the app first. */
    fetchFonts: async (signal?: AbortSignal): Promise<CaptionFont[]> => {
      return (await getJson("/api/fonts", FontListSchema, signal)).fonts;
    },

    changeFont: async (id: string, action: FontAction): Promise<CaptionFont[]> => {
      return (await write("POST", `/api/fonts/${encodeURIComponent(id)}/${action}`, {}, FontListSchema)).fonts;
    },

    /** A short made-up clip with these captions. Asking again ends the request before it. */
    fetchCaptionPreview: (request: CaptionPreviewRequest, signal: AbortSignal): Promise<Blob> => {
      return writeForFile("/api/captions/preview", request, signal);
    },

    /** One file per call, streamed raw so the browser can report progress. */
    uploadVideo: (file: File, onProgress: UploadProgress): Promise<StoredVideo> => {
      return withToken((t) => uploadOnce(file, t, onProgress));
    },

    fetchVideos: async (signal?: AbortSignal): Promise<StoredVideo[]> => {
      return (await getJson("/api/videos", VideosSchema, signal)).videos;
    },

    fetchVideo: (id: string, signal?: AbortSignal): Promise<VideoDetail> => {
      return getJson(`/api/videos/${encodeURIComponent(id)}`, VideoDetailSchema, signal);
    },

    /** The address the player streams an edited clip from. */
    clipUrl: (videoId: string, editId: string): string => {
      return `/api/videos/${encodeURIComponent(videoId)}/edits/${encodeURIComponent(editId)}/clip`;
    },

    saveVideoNote: async (id: string, note: string | null): Promise<string | null> => {
      return (await write("PUT", `/api/videos/${encodeURIComponent(id)}/note`, { note }, NoteSchema)).note;
    },

    /** Run everything (no ids) or Run selected. */
    startBatch: (videoIds?: readonly string[]): Promise<Batch> => {
      return write("POST", "/api/batches", videoIds === undefined ? {} : { videoIds }, BatchSchema);
    },

    fetchBatches: async (signal?: AbortSignal): Promise<Batch[]> => {
      return (await getJson("/api/batches", BatchesSchema, signal)).batches;
    },

    fetchBatch: (id: string, signal?: AbortSignal): Promise<Batch> => {
      return getJson(`/api/batches/${encodeURIComponent(id)}`, BatchSchema, signal);
    },

    continueBatch: (id: string): Promise<Batch> => {
      return write("POST", `/api/batches/${encodeURIComponent(id)}/continue`, {}, BatchSchema);
    },

    fetchHandoff: (id: string, signal?: AbortSignal): Promise<ClaudeHandoffPayload> => {
      return getJson(`/api/batches/${encodeURIComponent(id)}/handoff`, ClaudeHandoffPayloadSchema, signal);
    },

    markHanded: async (id: string): Promise<number> => {
      return (await write("POST", `/api/batches/${encodeURIComponent(id)}/handed`, {}, HandedSchema)).handed;
    },

    fetchLog: async (limit: number, signal?: AbortSignal): Promise<LogEntry[]> => {
      return (await getJson(`/api/log?limit=${String(limit)}`, LogSchema, signal)).entries;
    },
  };
}

export type Api = ReturnType<typeof createApi>;

/** The app's client, bound to the browser's fetch and XMLHttpRequest. */
export const api: Api = createApi({
  fetch: (input, init) => fetch(input, init),
  createXhr: () => new XMLHttpRequest() as unknown as XhrLike,
});

/* Kept for App.tsx until the shell is rebuilt. */
export const fetchEngines = api.fetchEngines;
export const fetchBots = api.fetchBots;
export const fetchLog = api.fetchLog;
