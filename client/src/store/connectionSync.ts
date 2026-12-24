import type { ConnectionState, ConnectionsReport, EngineId } from "@powsy/shared";
import type { StoreApi } from "zustand/vanilla";
import type { AppState } from "./useAppStore";

export const POLL_MS = 2000;

const MOVING: ReadonlySet<ConnectionState> = new Set(["checking", "signing-in", "waiting-to-disconnect", "disconnecting"]);

const stateOf = (report: ConnectionsReport | null, engine: EngineId): ConnectionState | null =>
  report?.connections.find((c) => c.engine === engine)?.state ?? null;

/**
 * Keeps the two accounts up to date: asks every 2 seconds while the server is in the
 * middle of something and the page is on screen. Returns a stop function.
 */
export function connectConnections(store: StoreApi<AppState>, page: Document = document): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let stopped = false;
  /** Accounts with a sign-in under way. */
  const signingIn = new Set<EngineId>();

  const moving = (): boolean => store.getState().connections?.connections.some((c) => MOVING.has(c.state)) === true;

  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const schedule = (): void => {
    if (stopped || page.visibilityState === "hidden" || !moving()) {
      clear();
      return;
    }
    if (timer !== null || reading) return;
    timer = setTimeout(() => {
      timer = null;
      void read();
    }, POLL_MS);
  };

  const read = async (): Promise<void> => {
    reading = true;
    try {
      await store.getState().loadConnections();
    } finally {
      reading = false;
      schedule();
    }
  };

  /** A plain check. The quota can wait until somebody opens AI Engines. */
  const checkAccounts = async (): Promise<void> => {
    await store.getState().checkEngines("refresh");
    if (!stopped) await store.getState().loadConnections();
  };

  /** What has to be asked again when the report changes. */
  const follow = (before: ConnectionsReport | null, after: ConnectionsReport): void => {
    let settled = false;
    let signedIn = false;
    for (const connection of after.connections) {
      const { engine, state, detail } = connection;
      if (state === "signing-in") signingIn.add(engine);
      if (MOVING.has(state)) continue;
      const earlier = stateOf(before, engine);
      if (earlier !== null && MOVING.has(earlier)) settled = true;
      // A refresh would wipe the words about a window that did not close.
      if (signingIn.delete(engine) && state === "connected" && !detail.includes("didn't close")) signedIn = true;
    }
    const { hold } = after;
    const found = hold !== null && hold.reason !== "disconnect" && hold.at !== before?.hold?.at;
    // The person who just signed in is looking at the card, so the quota is asked for too.
    if (signedIn) void store.getState().refreshConnections();
    // A bot can find the reason for a pause before any check does, and the cards show what a check found.
    else if (found) void checkAccounts();
    // The engine report behind the top bar is new once an account has settled.
    else if (settled) void store.getState().checkEngines("cached");
  };

  const unsubscribe = store.subscribe((state, previous) => {
    if (state.connections === previous.connections || state.connections === null) return;
    follow(previous.connections, state.connections);
    schedule();
  });

  /** Another tab or window may have changed something while the person was not in this one. */
  const onReturn = (): void => {
    clear();
    if (page.visibilityState !== "hidden" && !reading) void read();
  };
  page.addEventListener("visibilitychange", onReturn);
  // Two windows side by side are both on screen, so only the focus says which one is used.
  page.defaultView?.addEventListener("focus", onReturn);

  void read();

  return () => {
    stopped = true;
    clear();
    unsubscribe();
    page.removeEventListener("visibilitychange", onReturn);
    page.defaultView?.removeEventListener("focus", onReturn);
  };
}
