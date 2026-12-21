import type { ReactElement } from "react";
import { CheckField, FieldGroup, NumberField, SegmentedField } from "../fields";
import type { FormApi } from "../useSettingsForm";

export function ManagerForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <SegmentedField
        form={form}
        path="executionMode"
        label="How a batch runs"
        options={[
          { value: "run-all", label: "All stages" },
          { value: "step-by-step", label: "Step by step" },
        ]}
        hint="Step by step waits for Continue after each stage."
        className="span-2"
      />
      <NumberField
        form={form}
        path="maxCliCallsPerBatch"
        label="AI calls per batch"
        hint="A normal video uses 2 calls. A Gemini call on a 1-minute clip can take 1 to 3 minutes."
        min={1}
        max={500}
      />
      <NumberField form={form} path="maxRetriesPerBot" label="Retries per bot" min={0} max={5} />
      <FieldGroup form={form} path="checks" label="Checks before posting" className="span-2">
        <CheckField form={form} path="checks.checkCaptions" label="Captions fit each platform" />
        <CheckField form={form} path="checks.checkTimes" label="Post times are valid" />
        <CheckField form={form} path="checks.checkDuplicateCopy" label="No two captions are the same" />
        <CheckField form={form} path="checks.checkAffiliateDisclosure" label="Affiliate posts carry the disclosure tag" />
        <CheckField form={form} path="checks.checkFilesExist" label="Video files are still on disk" />
      </FieldGroup>
      <CheckField form={form} path="warnOnSlotVideoMismatch" label="Warn when slots and videos don't match" hint="For example 3 posts a day but 1 video queued." className="span-2" />
    </div>
  );
}
