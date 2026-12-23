import { PLATFORMS, PLATFORM_LABELS } from "@powsy/shared";
import type { ReactElement } from "react";
import { FieldGroup, NumberField, RuleChips, SegmentedField, TextField } from "../fields";
import type { FormApi } from "../useSettingsForm";
import { ENGINE_CHOICES } from "./engineOptions";

export function SeoForm({ form }: { readonly form: FormApi }): ReactElement {
  return (
    <div className="form-grid">
      <SegmentedField form={form} path="assignedEngine" label="Caption engine" options={ENGINE_CHOICES} hint="Captions use 2 AI calls per video: Gemini watches it, Claude writes the captions." />
      <SegmentedField
        form={form}
        path="language"
        label="Caption language"
        options={[
          { value: "auto", label: "Follow the video" },
          { value: "en", label: "English" },
          { value: "tl", label: "Tagalog" },
        ]}
        hint="Follow the video keeps Taglish as Taglish."
      />
      <TextField form={form} path="modelHint" label="Model name" hint="Optional. Passed to the CLI's model flag." nullable maxLength={80} />
      <RuleChips form={form} path="customRules" label="Caption rules" hint="Niche, tone, hooks, calls to action, banned words. Up to 30, each up to 200 characters." />
      <FieldGroup form={form} path="platformCaps" label="Limits per platform" className="span-2">
        <div className="caps-grid">
          {PLATFORMS.map((p) => (
            <div key={p} className="caps-row">
              <p className="field-label">{PLATFORM_LABELS[p]}</p>
              <NumberField form={form} path={`platformCaps.${p}.maxChars`} label="Most characters" min={50} max={10_000} />
              <NumberField form={form} path={`platformCaps.${p}.maxHashtags`} label="Most hashtags" min={0} max={30} />
            </div>
          ))}
        </div>
      </FieldGroup>
      <FieldGroup form={form} path="affiliate" label="Affiliate details" hint="Used only while Affiliate mode is on in the top bar." className="span-2">
        <div className="form-grid">
          <TextField form={form} path="affiliate.productName" label="Product name" maxLength={120} />
          <TextField form={form} path="affiliate.affiliateUrlOrCode" label="Link or code" hint="A referral code, or a link starting with https://." inputMode="url" maxLength={500} />
          <TextField form={form} path="affiliate.disclosureTag" label="Disclosure tag" hint="Required, like #ad." maxLength={40} />
          <SegmentedField
            form={form}
            path="affiliate.ctaStyle"
            label="Call to action"
            options={[
              { value: "soft", label: "Soft" },
              { value: "direct", label: "Direct" },
            ]}
          />
        </div>
      </FieldGroup>
    </div>
  );
}
