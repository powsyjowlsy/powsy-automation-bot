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
