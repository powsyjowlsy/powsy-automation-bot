import { CaptionPreviewRequestSchema } from "@powsy/shared";
import { useId, type ReactElement } from "react";
import type { Api } from "../../api";
import { FailIcon, InfoIcon } from "../../icons";
import { FieldError, SegmentedField } from "../fields";
import type { FormApi } from "../useSettingsForm";
import { CaptionPreview } from "./CaptionPreview";
import { FontSample, MoreFonts } from "./MoreFonts";
import { useFonts } from "./useFonts";

const FONT = "burnCaptions.font";

/** How burned-in captions look: the choices, the fonts and a preview. */
export function CaptionLook({ form, api }: { readonly form: FormApi; readonly api: Api }): ReactElement {
  const name = useId();
  const library = useFonts(api);
  const { fonts } = library;
  const chosen = form.valueAt(FONT);
  const missing = fonts?.find((f) => f.id === chosen && !f.installed);
  const unknown = fonts !== null && !fonts.some((f) => f.id === chosen);
  const error = form.errorFor(FONT);

  const request = CaptionPreviewRequestSchema.safeParse({
    look: {
      stylePreset: form.valueAt("burnCaptions.stylePreset"),
      size: form.valueAt("burnCaptions.size"),
      position: form.valueAt("burnCaptions.position"),
      font: chosen,
      animation: form.valueAt("burnCaptions.animation"),
    },
    resolution: form.valueAt("resolution"),
  });

  return (
    <div className="caption-look">
      <div className="caption-choices">
        <SegmentedField
          form={form}
          path="burnCaptions.stylePreset"
          label="Look"
          options={[
            { value: "clean", label: "Clean" },
            { value: "bold", label: "Bold" },
            { value: "boxed", label: "Boxed" },
            { value: "yellow", label: "Yellow" },
            { value: "card", label: "White card" },
            { value: "soft", label: "Soft shadow" },
          ]}
        />
        <SegmentedField
          form={form}
          path="burnCaptions.size"
          label="Text size"
          options={[
            { value: "small", label: "Small" },
            { value: "medium", label: "Medium" },
            { value: "large", label: "Large" },
          ]}
        />
        <SegmentedField
          form={form}
          path="burnCaptions.position"
          label="Position"
          options={[
            { value: "low", label: "Low" },
            { value: "middle", label: "Middle" },
          ]}
        />
        <SegmentedField
          form={form}
          path="burnCaptions.animation"
          label="Animation"
          options={[
            { value: "none", label: "None" },
            { value: "fade", label: "Fade" },
            { value: "pop", label: "Pop" },
            { value: "slide", label: "Slide up" },
          ]}
        />
      </div>

      <CaptionPreview api={api} request={request.success ? request.data : null} fontReady={missing === undefined} />

      <div className="caption-fonts">
        <fieldset className="segmented field" data-path={FONT} data-invalid={error !== undefined} aria-describedby={error !== undefined ? `${name}-error` : undefined}>
          <legend>Font</legend>
          <div role="status">
            {(missing !== undefined || unknown) && (
              <p className="inline-note">
                <InfoIcon className="icon" />
                <span>
                  {missing !== undefined
                    ? `${missing.name} is not on this computer, so captions will use Montserrat. You can download it under More fonts.`
                    : "The saved font is not one this version knows, so captions will use Montserrat."}
                </span>
              </p>
            )}
          </div>
          {library.loadError !== null && (
            <div className="inline-error" role="alert">
              <FailIcon className="icon" />
              <div className="font-load-error">
                <p>The fonts could not be listed. {library.loadError}</p>
                <button type="button" className="button button-secondary" onClick={library.reload}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {fonts === null && library.loadError === null && <p className="muted small">Loading fonts...</p>}
          {fonts !== null && (
            <div className="font-grid">
              {fonts
                .filter((f) => f.installed)
                .map((f) => (
                  <label key={f.id} className="font-card">
                    <FontSample id={f.id} />
                    <span className="font-card-name">
                      <input
                        type="radio"
                        name={name}
                        value={f.id}
                        checked={chosen === f.id}
                        disabled={form.disabled}
                        onChange={() => {
                          form.set(FONT, f.id);
                        }}
                      />
                      <span>{f.name}</span>
                    </span>
                  </label>
                ))}
            </div>
          )}
          <FieldError id={`${name}-error`} message={error} />
        </fieldset>
        {fonts !== null && (
          <MoreFonts
            library={library}
            fonts={fonts.filter((f) => !f.builtIn)}
            chosen={chosen}
            startOpen={missing !== undefined}
            disabled={form.disabled}
            onUse={(id) => {
              form.set(FONT, id);
            }}
          />
        )}
      </div>
    </div>
  );
}
