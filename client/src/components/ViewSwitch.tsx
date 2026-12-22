import { useId, type ReactElement } from "react";
import { CanvasIcon, OfficeIcon } from "../icons";
import type { ViewName } from "../lib/viewPref";
import { useAppStore } from "../store/useAppStore";

const OPTIONS: readonly { readonly value: ViewName; readonly label: string; readonly Icon: typeof OfficeIcon }[] = [
  { value: "office", label: "Office", Icon: OfficeIcon },
  { value: "canvas", label: "Canvas", Icon: CanvasIcon },
];

/** Picks the main view. It is in the bar and in the menu, so the radio name is per copy. */
export function ViewSwitch(): ReactElement {
  const name = useId();
  const view = useAppStore((s) => s.view);
  const setView = useAppStore((s) => s.setView);
  return (
    <fieldset className="segmented view-switch">
      <legend className="visually-hidden">View</legend>
      <div className="segmented-options">
        {OPTIONS.map(({ value, label, Icon }) => (
          <label key={value} className="segmented-option">
            <input
              type="radio"
              name={name}
              value={value}
              checked={view === value}
              onChange={() => {
                setView(value);
              }}
            />
            <span>
              <Icon className="icon" />
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
