import { PipelineEventSchema, type PipelineEvent } from "@powsy/shared";
import type { StoreApi } from "zustand/vanilla";
import { lastLogId } from "../lib/logBuffer";
import type { AppState } from "./useAppStore";

export const REFETCH_DEBOUNCE_MS = 300;
export const RECONNECT_MS = 3000;

/** The parts of EventSource this module uses, so tests can pass a fake. */
export interface EventSourceLike {
  readonly readyState: number;
  onopen: ((e: Event) => void) | null;
  onerror: ((e: Event) => void) | null;
  addEventListener(type: "log", listener: (e: MessageEvent<string>) => void): void;
  close(): void;
}

export type EventSourceFactory = (url: string) => EventSourceLike;

const CLOSED = 2;

export function parseLogData(data: string): PipelineEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(data) as unknown;
  } catch {
    return null;
  }
  const parsed = PipelineEventSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/**
 * Keeps the Bot log live: every `log` event goes into the store, and a burst of
 * events triggers one refetch of the batch and the video list. Returns a stop function.
 */
export function connectLogStream(store: StoreApi<AppState>, open: EventSourceFactory): () => void {
  let source: EventSourceLike | null = null;
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let everOpen = false;

  const refetchSoon = (): void => {
    if (refetchTimer !== null) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      refetchTimer = null;
      const s = store.getState();
      void s.refreshBatch();
      void s.refreshVideos();
      // A lost sign-in pauses all work, and the Bot log is how the page hears of it.
      void s.loadConnections();
    }, REFETCH_DEBOUNCE_MS);
  };

  const start = (): void => {
    const after = lastLogId(store.getState().log);
    const es = open(after > 0 ? `/api/log/stream?after=${String(after)}` : "/api/log/stream");
    source = es;
    es.onopen = () => {
      store.getState().setLogStatus("live");
      // After a gap, catch up on anything the batch did meanwhile.
      if (everOpen) refetchSoon();
      everOpen = true;
    };
    es.onerror = () => {
      if (stopped) return;
      store.getState().setLogStatus("reconnecting");
      if (es.readyState === CLOSED && reconnectTimer === null) {
        // The browser gave up (for example a non-200 answer); start a fresh stream.
        es.close();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (!stopped) start();
        }, RECONNECT_MS);
      }
    };
    es.addEventListener("log", (e) => {
      const event = parseLogData(e.data);
      if (event === null) return;
      store.getState().addLogEvents([event]);
      refetchSoon();
    });
  };

  store.getState().setLogStatus("connecting");
  start();

  return () => {
    stopped = true;
    if (refetchTimer !== null) clearTimeout(refetchTimer);
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    source?.close();
  };
}

export function browserEventSource(url: string): EventSourceLike {
  return new EventSource(url);
}
