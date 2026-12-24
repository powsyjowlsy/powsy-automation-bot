import type { ConnectionState, ConnectionsReport, EngineId } from "@powsy/shared";
import type { StoreApi } from "zustand/vanilla";
import { startPolling } from "./polling";
import type { AppState } from "./useAppStore";

export { POLL_MS } from "./polling";

const MOVING: ReadonlySet<ConnectionState> = new Set(["checking", "signing-in", "waiting-to-disconnect", "disconnecting"]);

const stateOf = (report: ConnectionsReport | null, engine: EngineId): ConnectionState | null =>
  report?.connections.find((c) => c.engine === engine)?.state ?? null;

/**
 * Keeps the two accounts up to date: asks every 2 seconds while the server is in the
 * middle of something and the page is on screen. Returns a stop function.
 */
export function connectConnections(store: StoreApi<AppState>, page: Document = document): () => void {
  let stopped = false;
  /** Accounts with a sign-in under way. */
  const signingIn = new Set<EngineId>();

  const moving = (): boolean => store.getState().connections?.connections.some((c) => MOVING.has(c.state)) === true;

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

  const polling = startPolling(page, moving, () => store.getState().loadConnections());
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.connections === previous.connections || state.connections === null) return;
    follow(previous.connections, state.connections);
    polling.update();
  });

  return () => {
    stopped = true;
    polling.stop();
    unsubscribe();
  };
}
