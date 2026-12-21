import { VIDEO_FORMATS } from "@powsy/shared";
import type { ReactElement } from "react";
import { CheckField, MultiCheckField, SegmentedField, TextField } from "../fields";
import type { FormApi } from "../useSettingsForm";

export function LoaderForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <MultiCheckField form={form} path="acceptedFormats" label="Accepted formats" options={VIDEO_FORMATS.map((f) => ({ value: f, label: f }))} hint="Other files are refused before they upload." />
      <SegmentedField
        form={form}
        path="targetAspectRatio"
        label="Target shape"
        options={[
          { value: "9:16", label: "9:16 vertical" },
          { value: "16:9", label: "16:9 wide" },
          { value: "1:1", label: "1:1 square" },
        ]}
      />
      <TextField form={form} path="stagingDir" label="Staging folder" hint="A folder inside the app's data folder, like staging or batches/week1." maxLength={120} />
      <TextField form={form} path="batchTag" label="Batch tag" hint="Optional. Leave empty for none." nullable maxLength={60} />
      <CheckField form={form} path="autoExtractAudio" label="Pull out the audio" hint="A small audio file Gemini can use when it can't read the video itself." className="span-2" />
    </div>
  );
}
