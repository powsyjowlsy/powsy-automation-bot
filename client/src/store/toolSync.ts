import type { ToolsReport } from "@powsy/shared";
import type { StoreApi } from "zustand/vanilla";
import { startPolling } from "./polling";
import type { AppState } from "./useAppStore";

const isBusy = (report: ToolsReport | null): boolean => report?.tools.some((t) => t.state !== "idle") === true;

/** Follows an install, also one that another tab started. Returns a stop function. */
export function connectTools(store: StoreApi<AppState>, page: Document = document): () => void {
  let stopped = false;

  /** The server has looked for the tool and checked everything again. This only reads what it found. */
  const showResult = async (): Promise<void> => {
    const before = store.getState().connections?.connections ?? [];
    await Promise.all([store.getState().loadConnections(), store.getState().checkEngines("cached")]);
    if (stopped) return;
    const { connections } = store.getState();
    // The app can have been signed in before the tool went away. Then the quota is asked for too.
    const found = connections?.connections.some((c) => c.state === "connected" && before.some((b) => b.engine === c.engine && b.state === "not-installed"));
    if (found === true) await store.getState().refreshConnections();
  };

  const polling = startPolling(
    page,
    () => isBusy(store.getState().tools),
    () => store.getState().loadTools(),
  );
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.tools === previous.tools) return;
    if (isBusy(previous.tools) && !isBusy(state.tools)) {
      // A refusal said that this install was in the way. It no longer is.
      store.setState({ toolErrors: {} });
      void showResult();
    }
    polling.update();
  });

  return () => {
    stopped = true;
    polling.stop();
    unsubscribe();
  };
}
