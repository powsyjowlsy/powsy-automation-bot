import type { EngineId, Hold } from "@powsy/shared";
import { useRef, useState, type ReactElement } from "react";
import { FailIcon, WarnIcon } from "../icons";
import { useKeepFocus } from "../lib/useKeepFocus";
import { useAppStore } from "../store/useAppStore";

const NAMES: Readonly<Record<EngineId, string>> = { "claude-cli": "Claude", "antigravity-cli": "Gemini" };

function messageFor({ reason, engine }: Hold): string {
  const safe = "Your videos are safe.";
  switch (reason) {
    case "sign-in-lost":
      return `Work is paused because ${NAMES[engine]} was signed out. ${safe}`;
    case "disconnect":
      // The sign-out can still fail or never run, so it isn't called done.
      return `Work is paused because you asked to sign out of ${NAMES[engine]}. ${safe}`;
    case "extra-usage":
      // Nothing in Powsy itself can turn them off, so the banner says where to go.
      return `Work is paused because usage credits (extra usage) are on in Claude. ${safe} Turn them off in Claude under Settings > Usage, then press Resume.`;
  }
}

/** Shown above every view while all work is paused. */
export function HoldBanner(): ReactElement {
  const hold = useAppStore((s) => s.connections?.hold ?? null);
  const geminiConnected = useAppStore((s) => s.connections?.connections.some((c) => c.engine === "antigravity-cli" && c.state === "connected") === true);
  const pending = useAppStore((s) => s.holdPending);
  const error = useAppStore((s) => s.holdError);
  const releaseHold = useAppStore((s) => s.releaseHold);
  const box = useRef<HTMLDivElement>(null);
  const focus = useKeepFocus(box, box, hold === null ? "" : hold.at);

  // So that the end of a pause is announced, but not the absence of one on a fresh page.
  const [wasHeld, setWasHeld] = useState(false);
  if (hold !== null && !wasHeld) setWasHeld(true);

  const message = hold === null ? "" : messageFor(hold);
  const resume = (label: string, className: string): ReactElement => (
    <button
      type="button"
      className={className}
      aria-disabled={pending}
      aria-busy={pending}
      onClick={() => {
        if (!pending) void releaseHold();
      }}
    >
      {label}
    </button>
  );

  return (
    <div ref={box} className={hold === null ? "hold-slot" : "hold-banner"} tabIndex={-1} {...focus}>
      <span className="visually-hidden" role="status">
        {hold === null && wasHeld ? "Work goes on." : message}
      </span>
      {hold !== null && (
        <>
          <p className="hold-text">
            <WarnIcon className="icon icon-warn" />
            <span>{message}</span>
          </p>
          <div className="actions">
            {resume("Resume", "button")}
            {hold.engine === "antigravity-cli" && !geminiConnected && resume("Go on without Gemini", "button button-secondary")}
          </div>
          {error !== null && (
            <p className="inline-error" role="alert">
              <FailIcon className="icon" />
              <span>{error}</span>
            </p>
          )}
        </>
      )}
    </div>
  );
}
