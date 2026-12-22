import type { ReactElement } from "react";
import { PlayIcon } from "../icons";
import { useAppStore } from "../store/useAppStore";
import type { Theme } from "../theme";
import { AffiliateSwitch } from "./AffiliateSwitch";
import { EngineStatusButton } from "./EngineStatusButton";
import { HeaderMenu } from "./HeaderMenu";
import { ThemeToggle } from "./ThemeToggle";
import { ViewSwitch } from "./ViewSwitch";

export function RunEverythingButton({ className = "button" }: { readonly className?: string }): ReactElement {
  const busy = useAppStore((s) => s.batchBusy);
  const runBatch = useAppStore((s) => s.runBatch);
  return (
    <button
      type="button"
      className={className}
      aria-busy={busy}
      disabled={busy}
      onClick={() => {
        void runBatch();
      }}
    >
      <PlayIcon className="icon" />
      <span>{busy ? "Starting..." : "Run everything"}</span>
    </button>
  );
}

export function TopBar({ theme, onThemeChange }: { readonly theme: Theme; readonly onThemeChange: (t: Theme) => void }): ReactElement {
  return (
    <header className="topbar">
      <h1 className="wordmark">
        <span>Powsy Automation Bot</span>
        <span className="tagline">24/7</span>
      </h1>
      <div className="topbar-actions">
        <ViewSwitch />
        <EngineStatusButton />
        <AffiliateSwitch />
        <ThemeToggle theme={theme} onChange={onThemeChange} />
        <RunEverythingButton />
      </div>
      <HeaderMenu theme={theme} onThemeChange={onThemeChange} />
    </header>
  );
}
