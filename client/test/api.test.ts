import { DEFAULT_SCHEDULER } from "@powsy/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError, BAD_ANSWER_MESSAGE, UNREACHABLE_MESSAGE, createApi, type XhrLike } from "../src/api";
import { INTERRUPTED_MESSAGE } from "../src/lib/uploadErrors";

type Handler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TOKEN_REFUSAL = { error: "Missing or wrong session token. Reload the page." };

function setup(handler: Handler, xhr?: () => XhrLike) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  let sessions = 0;
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "/api/session") {
      sessions += 1;
      return json(200, { app: "Powsy Automation Bot", token: `t${String(sessions)}` });
    }
    return handler(url, init);
  });
  const api = createApi({ fetch: fetchImpl, createXhr: xhr ?? (() => { throw new Error("no xhr in this test"); }) });
  return { api, calls, sessions: () => sessions };
}

function header(init: RequestInit | undefined, name: string): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.[name];
}

const goodBatch = {
  id: "b1",
  state: "running",
  stage: "loader",
  executionMode: "run-all",
  affiliateMode: false,
  videoIds: ["v1"],
  cliCallsUsed: 0,
  cliCallsBudget: 40,
  audit: null,
  note: null,
  createdAt: "2026-12-21T10:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
};

describe("session token", () => {
  it("is fetched once and sent on every write, never on reads", async () => {
    const { api, calls, sessions } = setup(() => json(200, { affiliateMode: true }));
    await api.fetchAppSettings();
    expect(sessions()).toBe(0);
    await api.saveAppSettings({ affiliateMode: true });
    await api.saveAppSettings({ affiliateMode: false });
    expect(sessions()).toBe(1);
    const writes = calls.filter((c) => c.init?.method === "PUT");
    expect(writes.map((c) => header(c.init, "x-powsy-token"))).toEqual(["t1", "t1"]);
    expect(writes[0]?.init?.body).toBe(JSON.stringify({ affiliateMode: true }));
  });

  it("gets a new token once and retries once after a token refusal", async () => {
    let n = 0;
    const { api, calls, sessions } = setup(() => {
      n += 1;
      return n === 1 ? json(403, TOKEN_REFUSAL) : json(200, { affiliateMode: true });
    });
    await expect(api.saveAppSettings({ affiliateMode: true })).resolves.toEqual({ affiliateMode: true });
    expect(sessions()).toBe(2);
    const writes = calls.filter((c) => c.init?.method === "PUT");
    expect(writes.map((c) => header(c.init, "x-powsy-token"))).toEqual(["t1", "t2"]);
  });

  it("gives up after one retry", async () => {
    const { api, calls } = setup(() => json(403, TOKEN_REFUSAL));
    await expect(api.saveAppSettings({ affiliateMode: true })).rejects.toMatchObject({ status: 403 });
    expect(calls.filter((c) => c.init?.method === "PUT")).toHaveLength(2);
  });

  it("does not retry an Origin refusal", async () => {
    const { api, calls } = setup(() => json(403, { error: "Requests must come from the Powsy page." }));
    await expect(api.saveAppSettings({ affiliateMode: true })).rejects.toThrow("Requests must come from the Powsy page.");
    expect(calls.filter((c) => c.init?.method === "PUT")).toHaveLength(1);
  });

  it("tries the session again on the next write when fetching it failed", async () => {
    let sessionCalls = 0;
    const fetchImpl = vi.fn((url: string) => {
      if (url === "/api/session") {
        sessionCalls += 1;
        if (sessionCalls === 1) return Promise.reject(new TypeError("offline"));
        return Promise.resolve(json(200, { app: "x", token: "t" }));
      }
      return Promise.resolve(json(200, { affiliateMode: false }));
    });
    const api = createApi({ fetch: fetchImpl, createXhr: () => { throw new Error("unused"); } });
    await expect(api.saveAppSettings({ affiliateMode: false })).rejects.toThrow(UNREACHABLE_MESSAGE);
    await expect(api.saveAppSettings({ affiliateMode: false })).resolves.toEqual({ affiliateMode: false });
  });
});

describe("answers and errors", () => {
  it("passes the server's issues through on 400", async () => {
    const issues = [{ path: "dailySlots.0.time", message: "Use 24-hour time, like 18:00." }];
    const { api } = setup(() => json(400, { error: "Some settings are not valid.", issues }));
    const err = await api.saveBotSettings("scheduler", DEFAULT_SCHEDULER).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, message: "Some settings are not valid.", issues });
  });

  it("reports an answer that does not fit the schema", async () => {
    const { api } = setup(() => json(200, { affiliateMode: "yes" }));
    await expect(api.fetchAppSettings()).rejects.toThrow(BAD_ANSWER_MESSAGE);
  });

  it("parses bot settings with that bot's own schema", async () => {
    const good = { bot: "scheduler", params: DEFAULT_SCHEDULER, source: "default", savedWasInvalid: false, updatedAt: null };
    const { api } = setup((_url, init) => (init?.method !== "PUT" ? json(200, good) : json(200, { ...good, params: { ...DEFAULT_SCHEDULER, maxPostsPerDay: 99 } })));
    await expect(api.fetchBotSettings("scheduler")).resolves.toEqual(good);
    await expect(api.saveBotSettings("scheduler", DEFAULT_SCHEDULER)).rejects.toThrow(BAD_ANSWER_MESSAGE);
  });

  it("words a server that cannot be reached", async () => {
    const { api } = setup(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(api.fetchVideos()).rejects.toMatchObject({ status: 0, message: UNREACHABLE_MESSAGE });
  });

  it("falls back to the status when an error body is not JSON", async () => {
    const { api } = setup(() => new Response("oops", { status: 502 }));
    await expect(api.fetchVideos()).rejects.toThrow("The server answered 502.");
  });

  it("accepts posts with status ready", async () => {
    const detail = {
      video: {
        id: "v1",
        originalName: "clip.mp4",
        sha256: "a".repeat(64),
        storedPath: "C:/x/clip.mp4",
        audioPath: null,
        durationMs: 58_000,
        width: 1080,
        height: 1920,
        sizeBytes: 10,
        batchTag: null,
        status: "ready",
        createdAt: "2026-12-21T10:00:00.000Z",
        note: null,
        edit: null,
      },
      edits: [],
      transcript: null,
      captions: [],
      posts: [
        { id: "p1", videoId: "v1", platform: "tiktok", scheduledAtUtc: null, status: "ready", timezone: null, localLabel: null, visibility: null, batchId: "b1" },
      ],
    };
    const { api } = setup(() => json(200, detail));
    await expect(api.fetchVideo("v1")).resolves.toEqual(detail);
  });
});

describe("edited clips", () => {
  const video = { id: "v1", originalName: "a.mp4", sha256: "a".repeat(64), storedPath: "C:/x/a.mp4", audioPath: null, durationMs: null, width: null, height: null, sizeBytes: 1, batchTag: null, status: "ready", createdAt: "2026-12-21T10:00:00.000Z", note: null };
  const summary = { attempt: 2, mode: "edit", state: "passed", outcome: "passed" };

  it("keeps each video's edit summary", async () => {
    const { api } = setup(() => json(200, { videos: [{ ...video, edit: summary }] }));
    await expect(api.fetchVideos()).resolves.toEqual([{ ...video, edit: summary }]);
  });

  it("keeps the edits in a video's detail and refuses one that is not whole", async () => {
    const edit = { ...summary, id: "e2", batchId: "b1", error: null, sourceDurationMs: 2000, durationMs: 1000, width: 1080, height: 1920, sizeBytes: 5, cutCount: 1, cutMs: 1000, captionsBurned: false, notes: [], review: null, hasClip: true, createdAt: "2026-12-21T10:00:00.000Z" };
    const detail = { video: { ...video, edit: summary }, transcript: null, captions: [], posts: [], edits: [edit] };
    await expect(setup(() => json(200, detail)).api.fetchVideo("v1")).resolves.toEqual(detail);
    await expect(setup(() => json(200, { ...detail, edits: [{ id: "e2" }] })).api.fetchVideo("v1")).rejects.toThrow("unexpected answer");
  });

  it("builds the clip's address", () => {
    const { api } = setup(() => json(200, {}));
    expect(api.clipUrl("v 1", "e/1")).toBe("/api/videos/v%201/edits/e%2F1/clip");
  });
});

describe("batches", () => {
  it("sends {} for Run everything and the ids for Run selected", async () => {
    const { api, calls } = setup(() => json(201, goodBatch));
    await api.startBatch();
    await api.startBatch(["v1", "v2"]);
    const posts = calls.filter((c) => c.url === "/api/batches");
    expect(posts.map((c) => c.init?.body)).toEqual(["{}", JSON.stringify({ videoIds: ["v1", "v2"] })]);
  });

  it("surfaces the refusal text", async () => {
    const { api } = setup(() => json(409, { error: "No videos are waiting. Drop some videos in first." }));
    await expect(api.startBatch()).rejects.toMatchObject({ status: 409, message: "No videos are waiting. Drop some videos in first." });
  });

  it("returns the handed count", async () => {
    const { api } = setup(() => json(200, { handed: 3 }));
    await expect(api.markHanded("b1")).resolves.toBe(3);
  });
});

/* ---------- Upload ---------- */

class FakeXhr implements XhrLike {
  status = 0;
  responseText = "";
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: Blob | null = null;
  upload: XhrLike["upload"] = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  constructor(private readonly respond: (x: FakeXhr) => void) {}
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(body: Blob): void {
    this.body = body;
    queueMicrotask(() => {
      this.respond(this);
    });
  }
}

const storedVideo = {
  id: "v1",
  originalName: "my clip #1.mp4",
  sha256: "b".repeat(64),
  storedPath: "C:/x/v1.mp4",
  audioPath: null,
  durationMs: null,
  width: null,
  height: null,
  sizeBytes: 3,
  batchTag: null,
  status: "queued",
  createdAt: "2026-12-21T10:00:00.000Z",
  note: null,
  edit: null,
};

describe("uploadVideo", () => {
  const file = new File([new Uint8Array([1, 2, 3])], "my clip #1.mp4");

  it("streams the raw file with the name in the query and reports progress", async () => {
    const xhrs: FakeXhr[] = [];
    const { api } = setup(
      () => json(500, {}),
      () => {
        const x = new FakeXhr((self) => {
          self.upload.onprogress?.({ loaded: 1, total: 3, lengthComputable: true });
          self.status = 201;
          self.responseText = JSON.stringify(storedVideo);
          self.onload?.();
        });
        xhrs.push(x);
        return x;
      },
    );
    const progress: number[] = [];
    await expect(api.uploadVideo(file, (p) => progress.push(p))).resolves.toEqual(storedVideo);
    expect(xhrs[0]?.url).toBe("/api/videos?name=my%20clip%20%231.mp4");
    expect(xhrs[0]?.headers).toMatchObject({ "Content-Type": "application/octet-stream", "x-powsy-token": "t1" });
    expect(xhrs[0]?.body).toBe(file);
    expect(progress).toEqual([1 / 3, 1]);
  });

  it("keeps the existing video id on a duplicate", async () => {
    const { api } = setup(
      () => json(500, {}),
      () =>
        new FakeXhr((self) => {
          self.status = 409;
          self.responseText = JSON.stringify({ error: "This video is already loaded as clip.mp4.", videoId: "v0" });
          self.onload?.();
        }),
    );
    await expect(api.uploadVideo(file, () => undefined)).rejects.toMatchObject({ status: 409, message: "This video is already loaded as clip.mp4.", videoId: "v0" });
  });

  it("never reports success when the connection closes with no answer", async () => {
    const { api } = setup(
      () => json(500, {}),
      () =>
        new FakeXhr((self) => {
          self.onerror?.();
        }),
    );
    await expect(api.uploadVideo(file, () => undefined)).rejects.toMatchObject({ status: 0, message: INTERRUPTED_MESSAGE });
  });

  it("retries once with a new token", async () => {
    let n = 0;
    const tokens: string[] = [];
    const { api } = setup(
      () => json(500, {}),
      () =>
        new FakeXhr((self) => {
          n += 1;
          tokens.push(self.headers["x-powsy-token"] ?? "");
          self.status = n === 1 ? 403 : 201;
          self.responseText = JSON.stringify(n === 1 ? TOKEN_REFUSAL : storedVideo);
          self.onload?.();
        }),
    );
    await expect(api.uploadVideo(file, () => undefined)).resolves.toEqual(storedVideo);
    expect(tokens).toEqual(["t1", "t2"]);
  });
});

describe("captions", () => {
  const request = { look: { stylePreset: "card", size: "large", position: "middle", font: "lato", animation: "slide" }, resolution: { width: 1080, height: 1920 } } as const;
  const lato = { id: "lato", name: "Lato", sizeBytes: 656_544, builtIn: false, installed: true };

  it("asks for a preview with the token and hands back the file", async () => {
    const { api, calls } = setup(() => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "video/mp4" } }));
    const signal = new AbortController().signal;
    const file = await api.fetchCaptionPreview(request, signal);
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
    const call = calls.at(-1);
    expect(call?.url).toBe("/api/captions/preview");
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.signal).toBe(signal);
    expect(header(call?.init, "x-powsy-token")).toBe("t1");
    expect(JSON.parse(call?.init?.body as string)).toEqual(request);
  });

  it("passes on why there is no preview, and tries once more with a new token", async () => {
    let refused = false;
    const { api, sessions } = setup(() => {
      if (!refused) {
        refused = true;
        return json(403, TOKEN_REFUSAL);
      }
      return json(503, { error: "There is no preview: FFmpeg was not found on this computer." });
    });
    await expect(api.fetchCaptionPreview(request, new AbortController().signal)).rejects.toMatchObject({ status: 503, message: "There is no preview: FFmpeg was not found on this computer." });
    expect(sessions()).toBe(2);
  });

  it("words a server that cannot be reached, but lets a cancelled preview through as cancelled", async () => {
    const broken = setup(() => Promise.reject(new TypeError("Failed to fetch")));
    await expect(broken.api.fetchCaptionPreview(request, new AbortController().signal)).rejects.toMatchObject({ status: 0, message: UNREACHABLE_MESSAGE });
    const cancelled = setup(() => Promise.reject(new DOMException("Aborted", "AbortError")));
    await expect(cancelled.api.fetchCaptionPreview(request, new AbortController().signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("lists, downloads and removes fonts", async () => {
    const { api, calls } = setup(() => json(200, { fonts: [lato] }));
    expect(await api.fetchFonts()).toEqual([lato]);
    expect(await api.changeFont("lato", "download")).toEqual([lato]);
    await api.changeFont("lato", "remove");
    expect(calls.map((c) => c.url)).toEqual(["/api/fonts", "/api/session", "/api/fonts/lato/download", "/api/fonts/lato/remove"]);
  });
});
