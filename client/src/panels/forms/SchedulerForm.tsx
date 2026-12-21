import type { ReactElement } from "react";
import { DaysField, NumberField, SegmentedField, SlotsEditor, TextField } from "../fields";
import type { FormApi } from "../useSettingsForm";

export function SchedulerForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <TextField form={form} path="timezone" label="Time zone" hint="A name like Asia/Manila." maxLength={64} />
      <NumberField form={form} path="maxPostsPerDay" label="Most posts a day" hint="Counted per platform." min={1} max={24} />
      <SlotsEditor form={form} path="dailySlots" label="Daily time slots" hint="24-hour time, like 18:00. Up to 12." />
      <DaysField form={form} path="activeDays" label="Days to post" />
      <NumberField form={form} path="platformStaggerMinutes" label="Gap between platforms" unit="minutes" min={0} max={240} />
      <SegmentedField
        form={form}
        path="collisionStrategy"
        label="When a slot is taken"
        options={[
          { value: "next-open", label: "Use the next open slot" },
          { value: "manual", label: "Ask me" },
        ]}
      />
    </div>
  );
}
