import { useEffect } from "react";

/** From this width the top bar shows everything and has no menu button. */
const WIDE = "(min-width: 1180px)";

/** Calls `run` when the window crosses that width, so a menu cannot stay open where it is hidden. `run` must be stable. */
export function useWideHeaderChange(run: () => void): void {
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(WIDE);
    media.addEventListener("change", run);
    return () => {
      media.removeEventListener("change", run);
    };
  }, [run]);
}
