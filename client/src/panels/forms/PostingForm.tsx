import { PLATFORMS, PLATFORM_LABELS } from "@powsy/shared";
import type { ReactElement } from "react";
import { CheckField, FieldGroup, SegmentedField, TextField } from "../fields";
import type { FormApi } from "../useSettingsForm";

export function PostingForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <FieldGroup form={form} path="platforms" label="Platforms" className="span-2">
        <div className="caps-grid">
          {PLATFORMS.map((p) => (
            <div key={p} className="caps-row">
              <CheckField form={form} path={`platforms.${p}.enabled`} label={PLATFORM_LABELS[p]} />
              <TextField form={form} path={`platforms.${p}.accountLabel`} label={`${PLATFORM_LABELS[p]} account`} hint="Optional, like @powsy." nullable maxLength={60} />
            </div>
          ))}
        </div>
      </FieldGroup>
      <SegmentedField
        form={form}
        path="defaultVisibility"
        label="Visibility"
        options={[
          { value: "draft", label: "Draft" },
          { value: "scheduled", label: "Scheduled" },
          { value: "public", label: "Public" },
        ]}
      />
      <SegmentedField
        form={form}
        path="deliveryMode"
        label="Delivery"
        options={[
          { value: "hand-to-claude", label: "Hand to Claude" },
          { value: "playwright-mcp", label: "Playwright (not built yet)", disabled: true },
        ]}
      />
      <CheckField form={form} path="includeUploadChecklist" label="Include the upload checklist" className="span-2" />
    </div>
  );
}
