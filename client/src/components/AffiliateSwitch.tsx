import type { ReactElement } from "react";
import { useAppStore } from "../store/useAppStore";

/** Saves at once; shows what the server saved. */
export function AffiliateSwitch(): ReactElement {
  const settings = useAppStore((s) => s.appSettings);
  const busy = useAppStore((s) => s.appSettingsBusy);
  const error = useAppStore((s) => s.appSettingsError);
  const setAffiliateMode = useAppStore((s) => s.setAffiliateMode);
  const on = settings?.affiliateMode ?? false;

  return (
    <span className="affiliate">
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={on}
        aria-busy={busy}
        disabled={settings === null || busy}
        onClick={() => {
          void setAffiliateMode(!on);
        }}
      >
        <span className="switch-track" aria-hidden="true" />
        <span>Affiliate mode</span>
      </button>
      {error !== null && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
