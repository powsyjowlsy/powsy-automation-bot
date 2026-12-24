import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

export const CONFIRM_WINDOW_MS = 4000;

export interface ConfirmButtonProps {
  readonly label: string;
  /** Shown after the first press, e.g. "Press again to reset". */
  readonly confirmLabel: string;
  /** Names the thing for screen readers, where the same button repeats in a list. */
  readonly subject?: string;
  readonly onConfirm: () => void;
  /** When false the first press acts at once (nothing would be lost). */
  readonly needsConfirm?: boolean;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly icon?: ReactNode;
}

/** A 2-step button: press once to arm, again within 4 seconds to act. */
export function ConfirmButton({
  label,
  confirmLabel,
  subject,
  onConfirm,
  needsConfirm = true,
  className = "button button-danger",
  disabled = false,
  busy = false,
  icon,
}: ConfirmButtonProps): ReactElement {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);

  const disarm = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setArmed(false);
  };

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const onClick = (): void => {
    if (!needsConfirm || armed) {
      disarm();
      onConfirm();
      return;
    }
    setArmed(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setArmed(false);
    }, CONFIRM_WINDOW_MS);
  };

  return (
    <>
      <button type="button" className={className} data-armed={armed} onClick={onClick} disabled={disabled || busy} aria-busy={busy}>
        {icon}
        <span>
          {armed ? confirmLabel : label}
          {subject !== undefined && <> <span className="visually-hidden">{subject}</span></>}
        </span>
      </button>
      <span className="visually-hidden" aria-live="polite">
        {armed ? `${confirmLabel}. This resets in 4 seconds.` : ""}
      </span>
    </>
  );
}
