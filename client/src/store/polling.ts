export const POLL_MS = 2000;

export interface Polling {
  /** Call it when what `moving` looks at has changed. */
  readonly update: () => void;
  readonly stop: () => void;
}

/**
 * Reads something from the server now, and again whenever the person comes back to the page.
 * While `moving` says that the server is in the middle of something and the page is on
 * screen, it reads every 2 seconds.
 */
export function startPolling(page: Document, moving: () => boolean, load: () => Promise<void>): Polling {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let stopped = false;

  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const update = (): void => {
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
      await load();
    } finally {
      reading = false;
      update();
    }
  };

  /** Another tab or window may have changed something while the person was not in this one. */
  const onReturn = (): void => {
    clear();
    if (page.visibilityState !== "hidden" && !reading) void read();
  };
  page.addEventListener("visibilitychange", onReturn);
  // Two windows side by side are both on screen, so only the focus says which one is used.
  page.defaultView?.addEventListener("focus", onReturn);

  void read();

  return {
    update,
    stop: () => {
      stopped = true;
      clear();
      page.removeEventListener("visibilitychange", onReturn);
      page.defaultView?.removeEventListener("focus", onReturn);
    },
  };
}
