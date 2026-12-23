import type { ReactElement } from "react";
import { CheckField, FieldGroup, NumberField, SegmentedField, TextField } from "../fields";
import type { FormApi } from "../useSettingsForm";

export function EditorForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <CheckField form={form} path="enabled" label="Edit clips" hint="Off passes clips through unchanged." className="span-2" />
      <FieldGroup form={form} path="resolution" label="Output size" hint="Wide and square videos keep their whole picture, over a blurred copy of it." className="span-2">
        <div className="form-grid">
          <NumberField form={form} path="resolution.width" label="Width" unit="px" min={144} max={4096} step={2} />
          <NumberField form={form} path="resolution.height" label="Height" unit="px" min={144} max={4096} step={2} />
        </div>
      </FieldGroup>
      <SegmentedField
        form={form}
        path="fps"
        label="Frame rate"
        options={[
          { value: 30, label: "30 fps" },
          { value: 60, label: "60 fps" },
        ]}
      />
      <TextField form={form} path="watermarkPath" label="Watermark image" hint="Optional. Full path to a .png, .jpg or .webp on this computer." nullable maxLength={1024} />
      <FieldGroup form={form} path="trimSilence" label="Trim silences" hint="Your original video is never changed." className="span-2">
        <CheckField form={form} path="trimSilence.enabled" label="Cut silent stretches" />
        <div className="form-grid">
          <NumberField form={form} path="trimSilence.noiseDb" label="Silence below" unit="dB" min={-80} max={-10} />
          <NumberField form={form} path="trimSilence.minDurationSec" label="Shortest silence to cut" unit="seconds" min={0.1} max={5} step={0.1} />
        </div>
      </FieldGroup>
      <FieldGroup form={form} path="normalizeLoudness" label="Loudness" className="span-2">
        <CheckField form={form} path="normalizeLoudness.enabled" label="Even out loudness" />
        <NumberField form={form} path="normalizeLoudness.targetLufs" label="Target loudness" unit="LUFS" min={-30} max={-5} />
      </FieldGroup>
      <FieldGroup form={form} path="burnCaptions" label="Captions on the video" hint="Gemini listens for the timing, which uses one more AI call per video. Without Gemini, clips go on without captions." className="span-2">
        <CheckField form={form} path="burnCaptions.enabled" label="Burn captions into the clip" />
        <SegmentedField
          form={form}
          path="burnCaptions.stylePreset"
          label="Caption style"
          options={[
            { value: "clean", label: "Clean" },
            { value: "bold", label: "Bold" },
            { value: "boxed", label: "Boxed" },
          ]}
        />
      </FieldGroup>
    </div>
  );
}
