import type { ReactElement } from "react";
import { MoonIcon, SunIcon } from "../icons";
import type { Theme } from "../theme";

export function ThemeToggle({ theme, onChange, withLabel = false }: { readonly theme: Theme; readonly onChange: (t: Theme) => void; readonly withLabel?: boolean }): ReactElement {
  const next: Theme = theme === "dark" ? "light" : "dark";
  const text = `Switch to ${next} theme`;
  return (
    <button
      type="button"
      className={withLabel ? "button button-quiet" : "icon-button"}
      aria-label={withLabel ? undefined : text}
      title={withLabel ? undefined : text}
      onClick={() => {
        onChange(next);
      }}
    >
      {theme === "dark" ? <SunIcon className="icon" /> : <MoonIcon className="icon" />}
      {withLabel && <span>{text}</span>}
    </button>
  );
}
