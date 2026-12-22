import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { CloseIcon, MenuIcon } from "../icons";
import type { Theme } from "../theme";
import { AffiliateSwitch } from "./AffiliateSwitch";
import { EngineStatusButton } from "./EngineStatusButton";
import { ThemeToggle } from "./ThemeToggle";
import { ViewSwitch } from "./ViewSwitch";

/** At 768px or less: one button that shows the view switch, Engines, Affiliate mode and Theme. */
export function HeaderMenu({ theme, onThemeChange }: { readonly theme: Theme; readonly onThemeChange: (t: Theme) => void }): ReactElement {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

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
    <div className="header-menu" ref={root}>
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
        <ViewSwitch />
        <EngineStatusButton
          onOpen={() => {
            setOpen(false);
          }}
        />
        <AffiliateSwitch />
        <ThemeToggle theme={theme} onChange={onThemeChange} withLabel />
      </div>
    </div>
  );
}
