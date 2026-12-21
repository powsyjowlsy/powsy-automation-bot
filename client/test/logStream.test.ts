import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../src/api";
import { REFETCH_DEBOUNCE_MS, RECONNECT_MS, connectLogStream, type EventSourceLike } from "../src/store/logStream";
import { createAppStore } from "../src/store/useAppStore";

class FakeSource implements EventSourceLike {
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  private listener: ((e: MessageEvent<string>) => void) | null = null;
  constructor(readonly url: string) {}
  addEventListener(_type: "log", listener: (e: MessageEvent<string>) => void): void {
    this.listener = listener;
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
  emit(data: unknown): void {
    this.listener?.({ data: typeof data === "string" ? data : JSON.stringify(data) } as MessageEvent<string>);
  }
}

function line(id: number) {
  return { id, at: "2026-12-21T10:00:00.000Z", bot: "seo", kind: "started", level: "info", message: `line ${String(id)}`, videoId: null };
}

function setup() {
  const refreshBatch = vi.fn(() => Promise.resolve());
  const refreshVideos = vi.fn(() => Promise.resolve());
  const store = createAppStore({} as Api);
  store.setState({ refreshBatch, refreshVideos });
  const sources: FakeSource[] = [];
  const stop = connectLogStream(store, (url) => {
    const s = new FakeSource(url);
    sources.push(s);
    return s;
  });
  return { store, sources, stop, refreshBatch, refreshVideos };
}

describe("connectLogStream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes live, merges events and skips repeats and bad lines", () => {
    const { store, sources } = setup();
    const es = sources[0];
    expect(es?.url).toBe("/api/log/stream");
    expect(store.getState().logStatus).toBe("connecting");
    es?.onopen?.(new Event("open"));
    expect(store.getState().logStatus).toBe("live");
    es?.emit(line(2));
    es?.emit(line(1));
    es?.emit(line(2));
    es?.emit("not json");
    es?.emit({ id: "x" });
    expect(store.getState().log.map((e) => e.id)).toEqual([1, 2]);
  });

  it("refetches the batch and videos once, 300 ms after a burst", () => {
    const { sources, refreshBatch, refreshVideos } = setup();
    const es = sources[0];
    es?.emit(line(1));
    vi.advanceTimersByTime(200);
    es?.emit(line(2));
    vi.advanceTimersByTime(REFETCH_DEBOUNCE_MS - 1);
    expect(refreshBatch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refreshBatch).toHaveBeenCalledTimes(1);
    expect(refreshVideos).toHaveBeenCalledTimes(1);
  });

  it("shows reconnecting while the browser retries, then live again", () => {
    const { store, sources } = setup();
    const es = sources[0];
    es?.onopen?.(new Event("open"));
    es?.onerror?.(new Event("error"));
    expect(store.getState().logStatus).toBe("reconnecting");
    es?.onopen?.(new Event("open"));
    expect(store.getState().logStatus).toBe("live");
    expect(sources).toHaveLength(1);
  });

  it("opens a new stream after the last id when the browser gives up", () => {
    const { store, sources } = setup();
    const es = sources[0];
    es?.emit(line(7));
    if (es) es.readyState = 2;
    es?.onerror?.(new Event("error"));
    expect(es?.closed).toBe(true);
    vi.advanceTimersByTime(RECONNECT_MS);
    expect(sources[1]?.url).toBe("/api/log/stream?after=7");
    expect(store.getState().logStatus).toBe("reconnecting");
  });

  it("stops cleanly", () => {
    const { sources, stop, refreshBatch } = setup();
    sources[0]?.emit(line(1));
    stop();
    vi.advanceTimersByTime(1000);
    expect(sources[0]?.closed).toBe(true);
    expect(refreshBatch).not.toHaveBeenCalled();
  });
});
