/** Ctrl+C, a request to stop, the app's own window being closed, and Ctrl+Break. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const;

export type StopSignal = (typeof STOP_SIGNALS)[number];

export interface SignalSource {
  once(signal: StopSignal, listener: () => void): unknown;
}

/**
 * Calls `stop` for everything that ends the app and still leaves it time to clean up.
 * When its window is closed, Windows gives the app a few seconds. Without a listener it
 * would end at once and leave an open sign-in window behind.
 */
export function onStopRequest(source: SignalSource, stop: (signal: StopSignal) => void): void {
  for (const signal of STOP_SIGNALS) {
    source.once(signal, () => {
      stop(signal);
    });
  }
}
