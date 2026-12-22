import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { HelpIcon } from "../icons";
import { useWideHeaderChange } from "../lib/wideHeader";
import { useAppStore } from "../store/useAppStore";

const ITEMS = [
  { kind: "help", label: "How to use" },
  { kind: "setup", label: "Setup guide" },
] as const;

/** The Help button and its two-item menu. */
export function HelpMenu(): ReactElement {
  /** Index of the focused item, or null while the menu is closed. */
  const [active, setActive] = useState<number | null>(null);
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const open = active !== null;
  useWideHeaderChange(
    useCallback(() => {
      setActive(null);
    }, []),
  );

  useEffect(() => {
    if (active !== null) items.current[active]?.focus();
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent): void => {
      if (root.current !== null && e.target instanceof Node && !root.current.contains(e.target)) setActive(null);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const leave = (): void => {
    trigger.current?.focus({ preventScroll: true });
    setActive(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (active === null) {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      setActive(e.key === "ArrowDown" ? 0 : ITEMS.length - 1);
      return;
    }
    if (e.key === "Tab") {
      // Focus moves to the trigger first, so Tab carries on from there.
      leave();
      return;
    }
    const n = ITEMS.length;
    let next: number;
    if (e.key === "ArrowDown") next = (active + 1) % n;
    else if (e.key === "ArrowUp") next = (active + n - 1) % n;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    else if (e.key === "Escape") {
      e.preventDefault();
      // Only this menu closes.
      e.stopPropagation();
      leave();
      return;
    } else return;
    e.preventDefault();
    setActive(next);
  };

  return (
    <div className="help-menu" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className="button button-quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          setActive(open ? null : 0);
        }}
      >
        <HelpIcon className="icon" />
        <span>Help</span>
      </button>
      {/* Focusable, so a click between the items keeps the keyboard in the menu. */}
      <div id={menuId} role="menu" tabIndex={-1} aria-label="Help" className="header-menu-panel help-menu-panel" hidden={!open}>
        {ITEMS.map(({ kind, label }, i) => (
          <button
            key={kind}
            ref={(el) => {
              items.current[i] = el;
            }}
            type="button"
            role="menuitem"
            tabIndex={active === i ? 0 : -1}
            className="button button-quiet"
            onFocus={() => {
              setActive(i);
            }}
            onClick={() => {
              // The dialog returns focus to whatever had it when it opened: the Help button.
              leave();
              setOpenModal({ kind });
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
