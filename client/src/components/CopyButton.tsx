import { useEffect, useRef, useState, type ReactElement } from "react";
import { CheckIcon, CopyIcon } from "../icons";

export interface CopyButtonProps {
  readonly text: string;
  readonly label: string;
  /** Names what is copied, for repeated buttons, e.g. "Copy TikTok caption". */
  readonly ariaLabel?: string;
}

type CopyState = "idle" | "copied" | "failed";

export function CopyButton({ text, label, ariaLabel }: CopyButtonProps): ReactElement {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async (): Promise<void> => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    try {
      // Throws when the clipboard is missing or blocked; both show the inline error.
      await navigator.clipboard.writeText(text);
      setState("copied");
      timer.current = window.setTimeout(() => {
        setState("idle");
      }, 2000);
    } catch {
      setState("failed");
    }
  };

  return (
    <span className="copy">
      <button
        type="button"
        className="button button-secondary"
        aria-label={ariaLabel}
        onClick={() => {
          void copy();
        }}
      >
        {state === "copied" ? <CheckIcon className="icon" /> : <CopyIcon className="icon" />}
        <span>{state === "copied" ? "Copied" : label}</span>
      </button>
      {state === "failed" && (
        <span className="field-error" role="alert">
          Couldn't copy. Select the text and press Ctrl+C.
        </span>
      )}
    </span>
  );
}
