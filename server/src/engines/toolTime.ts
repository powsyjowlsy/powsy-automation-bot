/** A time that a tool printed, in the one form the app uses. Null when there is none to read. */
export function readTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
