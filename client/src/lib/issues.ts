import type { z } from "zod";

/** One validation problem, as the server sends it: the Zod path joined with ".". */
export interface Issue {
  readonly path: string;
  readonly message: string;
}

/** Field path to its message. "" is the form as a whole. */
export type FieldErrors = Readonly<Record<string, string>>;

export function issuesFromZod(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
}

export function toFieldErrors(issues: readonly Issue[] | undefined): FieldErrors {
  const out: Record<string, string> = {};
  for (const issue of issues ?? []) {
    if (!(issue.path in out)) out[issue.path] = issue.message;
  }
  return out;
}

function related(key: string, path: string): boolean {
  if (key === path) return true;
  if (key.startsWith(`${path}.`)) return true; // a child of the changed field
  return key === "" || path.startsWith(`${key}.`); // a group that contains it
}

/** Drops the messages a change to `path` makes stale. Same object back when none do. */
export function clearFieldError(errors: FieldErrors, path: string): FieldErrors {
  const keys = Object.keys(errors);
  if (!keys.some((k) => related(k, path))) return errors;
  const out: Record<string, string> = {};
  for (const k of keys) {
    const message = errors[k];
    if (message !== undefined && !related(k, path)) out[k] = message;
  }
  return out;
}

const RULES: readonly (readonly [RegExp, (m: RegExpMatchArray) => string])[] = [
  [/^Too small: expected string to have >=1 characters?$/, () => "This can't be empty."],
  [/^Too small: expected string to have >=(\d+) characters$/, (m) => `Use at least ${m[1] ?? ""} characters.`],
  [/^Too big: expected string to have <=(\d+) characters$/, (m) => `Use ${m[1] ?? ""} characters or fewer.`],
  [/^Too small: expected number to be >=(-?[\d.]+)$/, (m) => `Use ${m[1] ?? ""} or more.`],
  [/^Too big: expected number to be <=(-?[\d.]+)$/, (m) => `Use ${m[1] ?? ""} or less.`],
  [/^Too small: expected number to be >(-?[\d.]+)$/, (m) => `Use more than ${m[1] ?? ""}.`],
  [/^Too big: expected number to be <(-?[\d.]+)$/, (m) => `Use less than ${m[1] ?? ""}.`],
  [/^Invalid input: expected number, received NaN$/, () => "Enter a number."],
  [/^Invalid input: expected int, received number$/, () => "Use a whole number."],
  [/^Too small: expected array to have >=(\d+) items?$/, (m) => `Add at least ${m[1] ?? ""}.`],
  [/^Too big: expected array to have <=(\d+) items$/, (m) => `Use ${m[1] ?? ""} or fewer.`],
  [/^Invalid option: expected one of /, () => "Pick one of the options."],
  [/^Invalid input$/, () => "This value isn't allowed."],
];

/** Plain wording for Zod's built-in messages; the schemas' own messages pass through. */
export function friendlyMessage(message: string): string {
  for (const [re, word] of RULES) {
    const m = message.match(re);
    if (m !== null) return word(m);
  }
  return message;
}

/** toFieldErrors with plain wording. */
export function toFriendlyFieldErrors(issues: readonly Issue[] | undefined): FieldErrors {
  return toFieldErrors((issues ?? []).map((i) => ({ path: i.path, message: friendlyMessage(i.message) })));
}
