import type { PipelineEvent } from "@powsy/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type StoredVideo } from "../src/api";
import { createAppStore } from "../src/store/useAppStore";

function video(id: string): StoredVideo {
  return {
    id,
    originalName: `${id}.mp4`,
    sha256: "c".repeat(64),
    storedPath: `C:/x/${id}.mp4`,
    audioPath: null,
    durationMs: null,
    width: null,
    height: null,
    sizeBytes: 1,
    batchTag: null,
    status: "queued",
    createdAt: "2026-12-21T10:00:00.000Z",
    note: null,
  };
}

function fakeApi(over: Partial<Api>): Api {
  return {
    fetchVideos: vi.fn(() => Promise.resolve([])),
    ...over,
  } as unknown as Api;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe("upload queue", () => {
  it("uploads one file at a time, in order", async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const releases: (() => void)[] = [];
    const uploadVideo = vi.fn((file: File, onProgress: (p: number) => void) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(file.name);
      onProgress(0.5);
      return new Promise<StoredVideo>((resolve) => {
        releases.push(() => {
          active -= 1;
          resolve(video(file.name));
        });
      });
    });
    const store = createAppStore(fakeApi({ uploadVideo }));
    store.setState({ acceptedFormats: [".mp4"] });
    store.getState().enqueueUploads([new File(["a"], "a.mp4"), new File(["b"], "b.mp4")]);
    await settle();
    expect(store.getState().uploads.map((u) => [u.fileName, u.state, u.progress])).toEqual([
      ["a.mp4", "uploading", 0.5],
      ["b.mp4", "waiting", 0],
    ]);
    releases[0]?.();
    await settle();
    releases[1]?.();
    await settle();
    expect(order).toEqual(["a.mp4", "b.mp4"]);
    expect(maxActive).toBe(1);
    expect(store.getState().uploads.map((u) => u.state)).toEqual(["done", "done"]);
  });

  it("refuses a wrong extension before sending anything", async () => {
    const uploadVideo = vi.fn();
    const store = createAppStore(fakeApi({ uploadVideo }));
    store.setState({ acceptedFormats: [".mp4", ".mov"] });
    store.getState().enqueueUploads([new File(["x"], "notes.txt")]);
    await settle();
    expect(uploadVideo).not.toHaveBeenCalled();
    expect(store.getState().uploads[0]).toMatchObject({ state: "failed", error: "Only .mp4, .mov files are accepted. Change this in Loader settings." });
  });

  it("keeps the existing video id on a duplicate and carries on with the next file", async () => {
    const uploadVideo = vi.fn((file: File) =>
      file.name === "dup.mp4"
        ? Promise.reject(new ApiError("This video is already loaded as a.mp4.", 409, { videoId: "v0" }))
        : Promise.resolve(video("v2")),
    );
    const store = createAppStore(fakeApi({ uploadVideo }));
    store.setState({ acceptedFormats: [".mp4"] });
    store.getState().enqueueUploads([new File(["a"], "dup.mp4"), new File(["b"], "new.mp4")]);
    await settle();
    expect(store.getState().uploads).toMatchObject([
      { state: "failed", error: "This video is already loaded as a.mp4.", videoId: "v0" },
      { state: "done", videoId: "v2" },
    ]);
  });
});

describe("batch actions", () => {
  it("shows the server's refusal inline and keeps the old batch", async () => {
    const startBatch = vi.fn(() => Promise.reject(new ApiError("No videos are waiting. Drop some videos in first.", 409)));
    const store = createAppStore(fakeApi({ startBatch }));
    await store.getState().runBatch();
    expect(startBatch).toHaveBeenCalledWith(undefined);
    expect(store.getState()).toMatchObject({ batch: null, batchBusy: false, batchError: "No videos are waiting. Drop some videos in first." });
  });
});

describe("affiliate mode", () => {
  it("shows what the server saved", async () => {
    const saveAppSettings = vi.fn(() => Promise.resolve({ affiliateMode: false }));
    const store = createAppStore(fakeApi({ saveAppSettings }));
    await store.getState().setAffiliateMode(true);
    expect(store.getState().appSettings).toEqual({ affiliateMode: false });
  });
});

describe("log", () => {
  it("only changes state when new lines arrive", () => {
    const store = createAppStore(fakeApi({}));
    const e: PipelineEvent = { id: 1, at: "2026-12-21T10:00:00.000Z", bot: "seo", kind: "started", level: "info", message: "m", videoId: null };
    store.getState().addLogEvents([e]);
    const first = store.getState().log;
    store.getState().addLogEvents([e]);
    expect(store.getState().log).toBe(first);
    expect(first).toHaveLength(1);
  });
});
