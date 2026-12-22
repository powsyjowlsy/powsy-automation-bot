import { describe, expect, it } from "vitest";
import { dragReducer, isFileDrag } from "../src/lib/dragFiles";

describe("isFileDrag", () => {
  it("is true only when Files is among the types", () => {
    expect(isFileDrag(["Files"])).toBe(true);
    expect(isFileDrag(["text/plain", "Files"])).toBe(true);
    expect(isFileDrag(["text/plain", "text/uri-list"])).toBe(false);
    expect(isFileDrag([])).toBe(false);
    expect(isFileDrag(null)).toBe(false);
    expect(isFileDrag(undefined)).toBe(false);
  });

  it("reads a list that is not an array", () => {
    const list = { length: 1, 0: "Files", item: () => "Files", contains: () => true };
    expect(isFileDrag(list as unknown as DOMStringList)).toBe(true);
  });
});

describe("dragReducer", () => {
  it("counts enters and leaves", () => {
    const one = dragReducer({ depth: 0 }, "enter");
    const two = dragReducer(one, "enter");
    expect(two.depth).toBe(2);
    expect(dragReducer(two, "leave").depth).toBe(1);
  });

  it("never goes below zero and resets to zero", () => {
    expect(dragReducer({ depth: 0 }, "leave").depth).toBe(0);
    expect(dragReducer({ depth: 3 }, "reset").depth).toBe(0);
  });
});
