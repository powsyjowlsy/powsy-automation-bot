/** Reads a dotted path ("dailySlots.0.time") from plain objects and arrays. */
export function getIn(source: unknown, path: string): unknown {
  if (path === "") return source;
  let cur: unknown = source;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Returns a copy with the value at a dotted path replaced; the input is not changed. */
export function setIn<T>(source: T, path: string, value: unknown): T {
  if (path === "") return value as T;
  const [head = "", ...rest] = path.split(".");
  const tail = rest.join(".");
  if (Array.isArray(source)) {
    const index = Number(head);
    if (!Number.isInteger(index) || index < 0) throw new Error(`Bad array index in path: ${path}`);
    const copy: unknown[] = [...(source as unknown[])];
    copy[index] = setIn(copy[index], tail, value);
    return copy as T;
  }
  if (source === null || typeof source !== "object") throw new Error(`Cannot set ${path} on a non-object`);
  const obj = source as Record<string, unknown>;
  return { ...obj, [head]: setIn(obj[head], tail, value) } as T;
}
