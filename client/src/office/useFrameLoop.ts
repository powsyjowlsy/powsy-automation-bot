import { useEffect, useRef } from "react";

/** Calls `onFrame` once per animation frame while `running` and the page is visible. */
export function useFrameLoop(onFrame: (nowMs: number) => void, running: boolean): void {
  const latest = useRef(onFrame);

  useEffect(() => {
    latest.current = onFrame;
  }, [onFrame]);

  useEffect(() => {
    if (!running) return undefined;
    let handle: number | null = null;
    const tick = (): void => {
      // Booked first, so that stopping from inside the callback cancels it.
      handle = requestAnimationFrame(tick);
      latest.current(Date.now());
    };
    const stop = (): void => {
      if (handle !== null) cancelAnimationFrame(handle);
      handle = null;
    };
    const sync = (): void => {
      if (document.visibilityState !== "visible") stop();
      else if (handle === null) handle = requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [running]);
}
