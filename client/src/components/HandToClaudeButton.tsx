import { useId, type ReactElement } from "react";
import { HandIcon } from "../icons";
import { handToClaudeState } from "../lib/handToClaude";
import { prefersReducedMotion } from "../lib/reducedMotion";
import { useAppStore } from "../store/useAppStore";

interface Props {
  /** Runs before the jump, so a menu holding the button can close first. */
  readonly onDone?: () => void;
  /** Shows why the button is off as text under it, for touch screens. */
  readonly showReason?: boolean;
}

/** Jumps to the Hand to Claude section. When off it stays focusable and says why. */
export function HandToClaudeButton({ onDone, showReason = false }: Props): ReactElement {
  const reasonId = useId();
  const batch = useAppStore((s) => s.batch);
  const { enabled, reason } = handToClaudeState(batch);

  const jump = (): void => {
    if (!enabled) return;
    onDone?.();
    const heading = document.getElementById("handoff-title");
    heading?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    // preventScroll, or focusing would cut the smooth scroll short.
    heading?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        type="button"
        className="button button-handoff"
        aria-disabled={enabled ? undefined : true}
        aria-describedby={reason === null ? undefined : reasonId}
        title={reason ?? undefined}
        onClick={jump}
      >
        <HandIcon className="icon" />
        <span>Hand to Claude</span>
      </button>
      {reason !== null && (
        <span id={reasonId} className={showReason ? "field-hint" : "visually-hidden"}>
          {reason}
        </span>
      )}
    </>
  );
}
