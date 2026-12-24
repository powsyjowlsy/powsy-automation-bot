const FIRST = Date.parse("0000-01-01T00:00:00.000Z");
const LAST = Date.parse("9999-12-31T23:59:59.999Z");

/**
 * A time that a tool printed, in the one form the app uses. Null when there is none to read,
 * or when its year doesn't have four digits: that is written in another form.
 */
export function readTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const at = new Date(value).getTime();
  return at >= FIRST && at <= LAST ? new Date(at).toISOString() : null;
}
