import type { CaptionFont } from "@powsy/shared";
import { useId, useRef, useState, type ReactElement } from "react";
import { ConfirmButton } from "../../components/ConfirmButton";
import { CheckIcon, FailIcon, TrashIcon } from "../../icons";
import { formatBytes } from "../../lib/format";
import type { FontLibrary } from "./useFonts";

/** A picture of the font, made by server/scripts/font-samples.ts. Its name stands beside it. */
export function FontSample({ id }: { readonly id: string }): ReactElement {
  return <img className="font-sample" src={`/font-samples/${id}.png`} alt="" width={480} height={120} loading="lazy" />;
}

interface RowProps {
  readonly font: CaptionFont;
  readonly library: FontLibrary;
  readonly inUse: boolean;
  readonly disabled: boolean;
  readonly onUse: () => void;
}

function FontRow({ font, library, inUse, disabled, onUse }: RowProps): ReactElement {
  const main = useRef<HTMLButtonElement>(null);
  const busy = library.busy[font.id];
  const error = library.errors[font.id];
  // Never truly disabled while it works, or the keyboard would lose its place.
  const idle = busy === undefined && !(font.installed && inUse);
  const label = busy === "download" ? "Downloading..." : !font.installed ? "Download" : inUse ? "In use" : "Use this font";

  const press = (): void => {
    if (!idle) return;
    if (font.installed) onUse();
    else void library.change(font.id, "download");
  };

  return (
    <li className="font-row">
      <FontSample id={font.id} />
      <p className="font-row-name">
        <span className="field-label">{font.name}</span>
        <span className="muted small">{formatBytes(font.sizeBytes)}</span>
      </p>
      <div className="actions">
        <button
          ref={main}
          type="button"
          className={font.installed ? "button button-secondary" : "button"}
          disabled={disabled}
          aria-disabled={!idle}
          aria-busy={busy === "download"}
          onClick={press}
        >
          {font.installed && inUse && <CheckIcon className="icon" />}
          <span>
            {label} <span className="visually-hidden">{font.name}</span>
          </span>
        </button>
        {font.installed && (
          <ConfirmButton
            label="Remove"
            confirmLabel="Press again to remove"
            subject={font.name}
            icon={<TrashIcon className="icon" />}
            disabled={disabled}
            busy={busy === "remove"}
            onConfirm={() => {
              // This button goes away with the font.
              main.current?.focus();
              void library.change(font.id, "remove");
            }}
          />
        )}
      </div>
      {error !== undefined && (
        <p className="field-error" role="alert">
          <FailIcon className="icon" />
          <span>{error}</span>
        </p>
      )}
    </li>
  );
}

export function MoreFonts({
  library,
  fonts,
  chosen,
  startOpen,
  disabled,
  onUse,
}: {
  readonly library: FontLibrary;
  readonly fonts: readonly CaptionFont[];
  readonly chosen: unknown;
  readonly startOpen: boolean;
  readonly disabled: boolean;
  readonly onUse: (id: string) => void;
}): ReactElement {
  const id = useId();
  const [open, setOpen] = useState(startOpen);
  return (
    <div className="more-fonts">
      <button
        type="button"
        className="button button-quiet"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? "Hide more fonts" : "More fonts"}
      </button>
      <div id={id} hidden={!open}>
        <p className="field-hint">Free fonts from Google Fonts. Each one is downloaded once and kept on this computer.</p>
        <ul className="font-list" aria-label="More fonts">
          {fonts.map((font) => (
            <FontRow
              key={font.id}
              font={font}
              library={library}
              inUse={chosen === font.id}
              disabled={disabled}
              onUse={() => {
                onUse(font.id);
              }}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}
