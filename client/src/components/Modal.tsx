import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, type ReactElement, type ReactNode } from "react";
import { CloseIcon } from "../icons";

const EXIT_MS = 190;

interface ModalControls {
  /** Plays the exit animation, then tells the owner to unmount. */
  readonly close: () => void;
}

const ModalContext = createContext<ModalControls | null>(null);

export function useModalClose(): () => void {
  const ctx = useContext(ModalContext);
  if (ctx === null) throw new Error("useModalClose must be used inside <Modal>");
  return ctx.close;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface ModalProps {
  readonly title: string;
  /** Called once the modal has closed and may be unmounted. */
  readonly onClosed: () => void;
  /**
   * Escape or the close button. Return false to keep the modal open (for example to
   * arm a 2-step close on a form with unsaved changes).
   */
  readonly onRequestClose?: () => boolean;
  readonly children: ReactNode;
  readonly wide?: boolean;
}

/** A native modal dialog: focus is trapped by the browser and returns to the opener. */
export function Modal({ title, onClosed, onRequestClose, children, wide = false }: ModalProps): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const closing = useRef(false);
  const titleId = useId();

  const close = useCallback(() => {
    const dialog = ref.current;
    if (closing.current) return;
    closing.current = true;
    if (dialog?.open === true) dialog.close();
    const done = (): void => {
      onClosed();
      const back = opener.current;
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
    if (prefersReducedMotion()) done();
    else window.setTimeout(done, EXIT_MS);
  }, [onClosed]);

  const requestClose = useCallback(() => {
    if (onRequestClose === undefined || onRequestClose()) close();
  }, [onRequestClose, close]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    // Strict mode runs this twice; the second run must not take the dialog itself as the opener.
    if (!dialog.open) {
      opener.current = document.activeElement;
      dialog.showModal();
    }
  }, []);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    const onCancel = (e: Event): void => {
      // Escape: decide here, so a dirty form can ask first.
      e.preventDefault();
      requestClose();
    };
    dialog.addEventListener("cancel", onCancel);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
    };
  }, [requestClose]);

  return (
    <dialog ref={ref} className={wide ? "modal modal-wide" : "modal"} aria-labelledby={titleId}>
      <ModalContext.Provider value={{ close }}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-button" aria-label={`Close ${title}`} onClick={requestClose}>
            <CloseIcon className="icon" />
          </button>
        </div>
        {children}
      </ModalContext.Provider>
    </dialog>
  );
}
