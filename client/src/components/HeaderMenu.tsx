import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";
import { CloseIcon, MenuIcon } from "../icons";
import { useWideHeaderChange } from "../lib/wideHeader";
import { useAppStore } from "../store/useAppStore";
import type { Theme } from "../theme";
import { AffiliateSwitch } from "./AffiliateSwitch";
import { EngineStatusButton } from "./EngineStatusButton";
import { HandToClaudeButton } from "./HandToClaudeButton";
import { ThemeToggle } from "./ThemeToggle";
import { ViewSwitch } from "./ViewSwitch";

/** Below 1180px: one button holding what the bar has no room for. */
export function HeaderMenu({ theme, onThemeChange }: { readonly theme: Theme; readonly onThemeChange: (t: Theme) => void }): ReactElement {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  useWideHeaderChange(
    useCallback(() => {
      setOpen(false);
    }, []),
  );

  // Focus goes to the menu button, so a dialog opened from here returns to something visible.
  const leave = (): void => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent): void => {
      if (root.current !== null && e.target instanceof Node && !root.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      className="header-menu"
      ref={root}
      onBlur={(e) => {
        // Tabbing on past the last item: the open panel would cover what has focus next.
        if (e.relatedTarget !== null && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="icon-button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        {open ? <CloseIcon className="icon" /> : <MenuIcon className="icon" />}
      </button>
      <div id={panelId} className="header-menu-panel" hidden={!open}>
        {/* menu-narrow: 768px or less. menu-mid: everything below 1180px, so it covers that band too. */}
        <div className="menu-narrow">
          <ViewSwitch />
        </div>
        <div className="menu-mid">
          <HandToClaudeButton onDone={leave} showReason />
        </div>
        <div className="menu-mid">
          <EngineStatusButton onOpen={leave} />
        </div>
        <div className="menu-mid">
          <AffiliateSwitch />
        </div>
        <div className="menu-mid">
          <ThemeToggle theme={theme} onChange={onThemeChange} withLabel />
        </div>
        <div className="menu-mid">
          <button
            type="button"
            className="button button-quiet"
            aria-haspopup="dialog"
            onClick={() => {
              leave();
              setOpenModal({ kind: "help" });
            }}
          >
            How to use
          </button>
        </div>
        <div className="menu-mid">
          <button
            type="button"
            className="button button-quiet"
            aria-haspopup="dialog"
            onClick={() => {
              leave();
              setOpenModal({ kind: "setup" });
            }}
          >
            Setup guide
          </button>
        </div>
      </div>
    </div>
  );
}
