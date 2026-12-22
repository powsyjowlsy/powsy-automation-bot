import { describe, expect, it } from "vitest";
import { isWalkable, OFFICE_MAP, type OfficeMap, type Tile } from "../src/office/map";
import { findPath } from "../src/office/path";

const open: OfficeMap = { ...OFFICE_MAP, blocked: [] };
const neighbours = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;

describe("findPath", () => {
  it("returns the tiles after the start up to the goal, shortest first", () => {
    expect(findPath(open, { x: 1, y: 1 }, { x: 3, y: 1 })).toEqual([{ x: 2, y: 1 }, { x: 3, y: 1 }]);
    expect(findPath(open, { x: 0, y: 0 }, { x: 5, y: 7 })).toHaveLength(12);
  });

  it("tries north, east, south, then west", () => {
    expect(findPath(open, { x: 5, y: 5 }, { x: 6, y: 4 })).toEqual([{ x: 5, y: 4 }, { x: 6, y: 4 }]);
    expect(findPath(open, { x: 5, y: 5 }, { x: 4, y: 6 })).toEqual([{ x: 5, y: 6 }, { x: 4, y: 6 }]);
  });

  it("goes round furniture", () => {
    const path = findPath(OFFICE_MAP, { x: 2, y: 5 }, { x: 2, y: 7 });
    expect(path).toHaveLength(4);
    let previous: Tile = { x: 2, y: 5 };
    for (const tile of path) {
      expect(isWalkable(tile)).toBe(true);
      expect(neighbours(previous, tile)).toBe(true);
      previous = tile;
    }
  });

  it("is empty when already there or unreachable", () => {
    expect(findPath(OFFICE_MAP, { x: 2, y: 2 }, { x: 2, y: 2 })).toEqual([]);
    expect(findPath(OFFICE_MAP, { x: 2, y: 2 }, { x: 5, y: 1 })).toEqual([]);
    const walled: OfficeMap = { ...OFFICE_MAP, blocked: [{ id: "wall", zone: "lounge", tiles: [{ x: 1, y: 0 }, { x: 0, y: 1 }] }] };
    expect(findPath(walled, { x: 0, y: 0 }, { x: 5, y: 5 })).toEqual([]);
  });
});
