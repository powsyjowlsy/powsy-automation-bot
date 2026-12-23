import type { ReactElement } from "react";
import { CheckField, NumberField, SegmentedField } from "../fields";
import type { FormApi } from "../useSettingsForm";
import { ENGINE_CHOICES } from "./engineOptions";

export function RvsForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <CheckField form={form} path="enabled" label="Review edits" hint="Off passes clips through without a review." className="span-2" />
      <SegmentedField form={form} path="assignedEngine" label="Engine" options={ENGINE_CHOICES} hint="Each review uses one AI call from the batch budget. Claude looks at still frames; Gemini watches the clip." />
      <SegmentedField
        form={form}
        path="strictness"
        label="When a review fails"
        options={[
          { value: "advisory", label: "Warn only" },
          { value: "blocking", label: "Block posting" },
        ]}
      />
      <NumberField form={form} path="minDurationSec" label="Shortest length" unit="seconds" min={1} max={600} />
      <NumberField form={form} path="maxDurationSec" label="Longest length" unit="seconds" min={1} max={600} />
      <SegmentedField
        form={form}
        path="maxRevisionLoops"
        label="Re-edits per clip"
        hint="Each re-edit is reviewed again, which uses one more AI call."
        options={[0, 1, 2, 3].map((n) => ({ value: n, label: String(n) }))}
      />
      <CheckField form={form} path="checkHookFirst3Sec" label="Check the hook in the first 3 seconds" />
    </div>
  );
}
