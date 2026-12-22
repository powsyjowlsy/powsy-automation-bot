/** True when the drag carries files, not just text or a link. */
export function isFileDrag(types: readonly string[] | DOMStringList | null | undefined): boolean {
  return types !== null && types !== undefined && Array.from(types).includes("Files");
}

/** How many nested elements the drag is inside; above zero means it is over the page. */
export interface DragCounter {
  readonly depth: number;
}

export function dragReducer(s: DragCounter, e: "enter" | "leave" | "reset"): DragCounter {
  if (e === "enter") return { depth: s.depth + 1 };
  if (e === "leave") return { depth: Math.max(0, s.depth - 1) };
  return { depth: 0 };
}
