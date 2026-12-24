import { DAY_PRESETS, type Weekday } from "@powsy/shared";
import { useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { CloseIcon, FailIcon, PlusIcon } from "../icons";
import type { FormApi } from "./useSettingsForm";

/*
 * Form fields bound to a settings form by dotted path. Each marks itself with
 * aria-invalid and data-path, so a failed save can focus the first bad field.
 */

function describedBy(...ids: (string | false | undefined)[]): string | undefined {
  const list = ids.filter((x): x is string => typeof x === "string" && x.length > 0);
  return list.length > 0 ? list.join(" ") : undefined;
}

export function FieldError({ id, message }: { readonly id: string; readonly message: string | undefined }): ReactElement | null {
  if (message === undefined) return null;
  return (
    <p id={id} className="field-error">
      <FailIcon className="icon" />
      <span>{message}</span>
    </p>
  );
}

interface BaseProps {
  readonly form: FormApi;
  readonly path: string;
  readonly label: string;
  readonly hint?: string;
  readonly className?: string;
}

export function TextField({
  form,
  path,
  label,
  hint,
  className,
  nullable = false,
  placeholder,
  maxLength,
  inputMode,
  mask,
}: BaseProps & {
  readonly nullable?: boolean;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly inputMode?: "text" | "numeric" | "url";
  /** Filters keystrokes for rigid formats, e.g. digits and a colon for times. */
  readonly mask?: (raw: string) => string;
}): ReactElement {
  const id = useId();
  const error = form.errorFor(path);
  const raw = form.valueAt(path);
  const value = typeof raw === "string" ? raw : "";
  return (
    <div className={className ? `field ${className}` : "field"}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {hint !== undefined && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      <input
        id={id}
        className="input"
        type="text"
        data-path={path}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        inputMode={inputMode}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        disabled={form.disabled}
        aria-invalid={error !== undefined}
        aria-describedby={describedBy(hint !== undefined && `${id}-hint`, error !== undefined && `${id}-error`)}
        onChange={(e) => {
          const next = mask ? mask(e.target.value) : e.target.value;
          form.set(path, nullable && next.trim() === "" ? null : next);
        }}
        onBlur={() => {
          form.blur(path);
        }}
      />
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export function NumberField({
  form,
  path,
  label,
  hint,
  className,
  min,
  max,
  step = 1,
  unit,
}: BaseProps & { readonly min: number; readonly max: number; readonly step?: number; readonly unit?: string }): ReactElement {
  const id = useId();
  const error = form.errorFor(path);
  const raw = form.valueAt(path);
  const value = typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "";
  return (
    <div className={className ? `field ${className}` : "field"}>
      <label className="field-label" htmlFor={id}>
        {label}
        {unit !== undefined && <span className="muted"> ({unit})</span>}
      </label>
      {hint !== undefined && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      <input
        id={id}
        className="input"
        type="number"
        data-path={path}
        inputMode={step % 1 === 0 && min >= 0 ? "numeric" : "decimal"}
        min={min}
        max={max}
        step={step}
        value={value}
        enterKeyHint="done"
        disabled={form.disabled}
        aria-invalid={error !== undefined}
        aria-describedby={describedBy(hint !== undefined && `${id}-hint`, error !== undefined && `${id}-error`)}
        onChange={(e) => {
          form.set(path, e.target.value.trim() === "" ? Number.NaN : Number(e.target.value));
        }}
        onBlur={() => {
          form.blur(path);
        }}
      />
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export function CheckField({ form, path, label, hint, className }: BaseProps): ReactElement {
  const id = useId();
  const error = form.errorFor(path);
  return (
    <div className={className ? `field ${className}` : "field"}>
      <label className="check-row" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          data-path={path}
          checked={form.valueAt(path) === true}
          disabled={form.disabled}
          aria-invalid={error !== undefined}
          aria-describedby={describedBy(hint !== undefined && `${id}-hint`, error !== undefined && `${id}-error`)}
          onChange={(e) => {
            form.set(path, e.target.checked);
          }}
        />
        <span className="field-label">{label}</span>
      </label>
      {hint !== undefined && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export interface Choice<V extends string | number> {
  readonly value: V;
  readonly label: string;
  readonly disabled?: boolean;
}

/** A radio group drawn as a segmented control; for a few choices with short names. */
export function SegmentedField<V extends string | number>({
  form,
  path,
  label,
  hint,
  className,
  options,
}: BaseProps & { readonly options: readonly Choice<V>[] }): ReactElement {
  const name = useId();
  const error = form.errorFor(path);
  const current = form.valueAt(path);
  return (
    <fieldset
      className={className ? `segmented field ${className}` : "segmented field"}
      data-path={path}
      data-invalid={error !== undefined}
      aria-describedby={describedBy(hint !== undefined && `${name}-hint`, error !== undefined && `${name}-error`)}
    >
      <legend>{label}</legend>
      {hint !== undefined && (
        <p id={`${name}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      <div className={error !== undefined ? "segmented-options group-invalid" : "segmented-options"}>
        {options.map((o) => (
          <label key={String(o.value)} className="segmented-option">
            <input
              type="radio"
              name={name}
              value={String(o.value)}
              checked={current === o.value}
              disabled={form.disabled || o.disabled === true}
              onChange={() => {
                form.set(path, o.value);
              }}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      <FieldError id={`${name}-error`} message={error} />
    </fieldset>
  );
}

/** A labelled group of fields that can carry its own error (e.g. "Pick at least one day."). */
export function FieldGroup({
  form,
  path,
  label,
  hint,
  children,
  className,
}: BaseProps & { readonly children: ReactNode }): ReactElement {
  const id = useId();
  const error = form.errorFor(path);
  return (
    <fieldset
      className={className ? `group ${className}` : "group"}
      data-path={path}
      data-invalid={error !== undefined}
      aria-describedby={describedBy(hint !== undefined && `${id}-hint`, error !== undefined && `${id}-error`)}
    >
      <legend className="field-label">{label}</legend>
      {hint !== undefined && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {children}
      <FieldError id={`${id}-error`} message={error} />
    </fieldset>
  );
}

/** Checkboxes over a fixed list, stored as an array of the chosen values in list order. */
export function MultiCheckField<V extends string | number>({
  form,
  path,
  label,
  hint,
  className,
  options,
}: BaseProps & { readonly options: readonly Choice<V>[] }): ReactElement {
  const raw = form.valueAt(path);
  const chosen = new Set<unknown>(Array.isArray(raw) ? (raw as unknown[]) : []);
  return (
    <FieldGroup form={form} path={path} label={label} {...(hint !== undefined ? { hint } : {})} {...(className !== undefined ? { className } : {})}>
      <div className="check-grid">
        {options.map((o) => (
          <label key={String(o.value)} className="check-row">
            <input
              type="checkbox"
              checked={chosen.has(o.value)}
              disabled={form.disabled}
              onChange={(e) => {
                const next = options.filter((x) => (x.value === o.value ? e.target.checked : chosen.has(x.value))).map((x) => x.value);
                form.set(path, next);
              }}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </FieldGroup>
  );
}

/**
 * Stable React keys for a list whose items have no id of their own (slots, rules):
 * a key stays with its row when an earlier row is removed. Length changes from
 * outside (add, reset to defaults) are matched during render.
 */
function newKey(): string {
  return crypto.randomUUID();
}

function useStableKeys(length: number): { readonly keys: readonly string[]; readonly removeAt: (i: number) => void } {
  const [keys, setKeys] = useState<readonly string[]>(() => Array.from({ length }, newKey));
  if (keys.length !== length) {
    const next = keys.length > length ? keys.slice(0, length) : [...keys, ...Array.from({ length: length - keys.length }, newKey)];
    setKeys(next);
    return { keys: next, removeAt: () => undefined };
  }
  return {
    keys,
    removeAt: (i) => {
      setKeys((k) => k.filter((_, j) => j !== i));
    },
  };
}

/* ---------- Rule chips (SEO customRules) ---------- */

export const MAX_RULES = 30;
export const MAX_RULE_CHARS = 200;

export function checkNewRule(text: string, existing: readonly string[]): string | null {
  const t = text.trim();
  if (t.length === 0) return "Type a rule first.";
  if (t.length > MAX_RULE_CHARS) return `Use ${String(MAX_RULE_CHARS)} characters or fewer.`;
  if (existing.length >= MAX_RULES) return `You can have up to ${String(MAX_RULES)} rules.`;
  if (existing.some((r) => r.toLowerCase() === t.toLowerCase())) return "That rule is already in the list.";
  return null;
}

export function RuleChips({ form, path, label, hint }: BaseProps): ReactElement {
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const raw = form.valueAt(path);
  const rules = Array.isArray(raw) ? (raw as string[]) : [];
  const groupError = form.errorFor(path);
  const { keys, removeAt } = useStableKeys(rules.length);

  const add = (): void => {
    const problem = checkNewRule(draft, rules);
    if (problem !== null) {
      setDraftError(problem);
      return;
    }
    form.set(path, [...rules, draft.trim()]);
    setDraft("");
    setDraftError(null);
  };

  return (
    <fieldset className="group span-2" data-path={path} data-invalid={groupError !== undefined}>
      <legend className="field-label">{label}</legend>
      {hint !== undefined && <p className="field-hint">{hint}</p>}
      {rules.length === 0 ? (
        <p className="muted small">No rules yet.</p>
      ) : (
        <ul className="chip-list" aria-label="Rules">
          {rules.map((rule, i) => {
            const error = form.errorFor(`${path}.${String(i)}`);
            return (
              <li key={keys[i]} className={error !== undefined ? "chip group-invalid" : "chip"} data-path={`${path}.${String(i)}`} data-invalid={error !== undefined}>
                <span>{rule}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove rule: ${rule}`}
                  disabled={form.disabled}
                  onClick={() => {
                    removeAt(i);
                    form.set(
                      path,
                      rules.filter((_, j) => j !== i),
                    );
                    document.getElementById(inputId)?.focus();
                  }}
                >
                  <CloseIcon className="icon" />
                </button>
                {error !== undefined && <span className="visually-hidden">{error}</span>}
              </li>
            );
          })}
        </ul>
      )}
      <div className="add-row">
        <label className="visually-hidden" htmlFor={inputId}>
          New rule
        </label>
        <input
          id={inputId}
          className="input"
          type="text"
          value={draft}
          maxLength={MAX_RULE_CHARS + 20}
          placeholder="e.g. No profanity"
          autoComplete="off"
          enterKeyHint="enter"
          disabled={form.disabled}
          aria-invalid={draftError !== null}
          aria-describedby={draftError !== null ? `${inputId}-error` : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            setDraftError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="button button-secondary" onClick={add} disabled={form.disabled}>
          <PlusIcon className="icon" />
          <span>Add rule</span>
        </button>
      </div>
      <FieldError id={`${inputId}-error`} message={draftError ?? undefined} />
      <FieldError id={`${inputId}-group-error`} message={groupError} />
      <p className="field-hint">
        {rules.length} of {MAX_RULES} rules
      </p>
    </fieldset>
  );
}

/* ---------- Scheduler slots and days ---------- */

export const MAX_SLOTS = 12;

/** Keeps digits and one colon, max "HH:MM". */
export function maskTime(raw: string): string {
  const cleaned = raw.replace(/[^\d:]/g, "");
  const [h = "", m] = cleaned.split(":");
  const out = m === undefined ? h.slice(0, 2) : `${h.slice(0, 2)}:${m.slice(0, 2)}`;
  return out.slice(0, 5);
}

interface Slot {
  readonly time: string;
  readonly label: string;
}

export function SlotsEditor({ form, path, label, hint }: BaseProps): ReactElement {
  const raw = form.valueAt(path);
  const slots = Array.isArray(raw) ? (raw as Slot[]) : [];
  const { keys, removeAt } = useStableKeys(slots.length);
  const addButton = useRef<HTMLButtonElement>(null);
  return (
    <FieldGroup form={form} path={path} label={label} className="span-2" {...(hint !== undefined ? { hint } : {})}>
      <ol className="slot-list">
        {slots.map((slot, i) => (
          <li key={keys[i]} className="slot-row">
            <TextField form={form} path={`${path}.${String(i)}.time`} label={`Slot ${String(i + 1)} time`} placeholder="18:00" maxLength={5} inputMode="numeric" mask={maskTime} />
            <TextField form={form} path={`${path}.${String(i)}.label`} label={`Slot ${String(i + 1)} label`} placeholder="after office" maxLength={40} />
            <button
              type="button"
              className="icon-button slot-remove"
              aria-label={`Remove slot ${String(i + 1)}${slot.time ? ` at ${slot.time}` : ""}`}
              disabled={form.disabled || slots.length <= 1}
              onClick={() => {
                removeAt(i);
                form.set(
                  path,
                  slots.filter((_, j) => j !== i),
                );
                addButton.current?.focus();
              }}
            >
              <CloseIcon className="icon" />
            </button>
          </li>
        ))}
      </ol>
      <div className="actions">
        <button
          ref={addButton}
          type="button"
          className="button button-secondary"
          disabled={form.disabled || slots.length >= MAX_SLOTS}
          onClick={() => {
            form.set(path, [...slots, { time: "", label: "" }]);
          }}
        >
          <PlusIcon className="icon" />
          <span>Add slot</span>
        </button>
        <span className="muted small">
          {slots.length} of {MAX_SLOTS} slots
        </span>
      </div>
    </FieldGroup>
  );
}

const DAY_NAMES: readonly { readonly day: Weekday; readonly short: string; readonly long: string }[] = [
  { day: 1, short: "Mon", long: "Monday" },
  { day: 2, short: "Tue", long: "Tuesday" },
  { day: 3, short: "Wed", long: "Wednesday" },
  { day: 4, short: "Thu", long: "Thursday" },
  { day: 5, short: "Fri", long: "Friday" },
  { day: 6, short: "Sat", long: "Saturday" },
  { day: 0, short: "Sun", long: "Sunday" },
];

const PRESET_LABELS: Readonly<Record<keyof typeof DAY_PRESETS, string>> = {
  "every-day": "Every day",
  weekdays: "Weekdays",
  "mon-wed-fri": "Mon, Wed, Fri",
};

function sameDays(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && [...a].sort().every((d, i) => d === [...b].sort()[i]);
}

export function DaysField({ form, path, label }: BaseProps): ReactElement {
  const raw = form.valueAt(path);
  const days = Array.isArray(raw) ? (raw as Weekday[]) : [];
  const toggle = (day: Weekday): void => {
    const next = days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b);
    form.set(path, next);
  };
  return (
    <FieldGroup form={form} path={path} label={label} className="span-2">
      <div className="actions" role="group" aria-label="Quick picks">
        {(Object.keys(DAY_PRESETS) as (keyof typeof DAY_PRESETS)[]).map((key) => (
          <button
            key={key}
            type="button"
            className="toggle-chip"
            aria-pressed={sameDays(days, DAY_PRESETS[key])}
            disabled={form.disabled}
            onClick={() => {
              form.set(path, [...DAY_PRESETS[key]]);
            }}
          >
            {PRESET_LABELS[key]}
          </button>
        ))}
      </div>
      <div className="day-grid">
        {DAY_NAMES.map((d) => (
          <label key={d.day} className="check-row">
            <input
              type="checkbox"
              checked={days.includes(d.day)}
              disabled={form.disabled}
              onChange={() => {
                toggle(d.day);
              }}
            />
            <span aria-hidden="true">{d.short}</span>
            <span className="visually-hidden">{d.long}</span>
          </label>
        ))}
      </div>
    </FieldGroup>
  );
}
