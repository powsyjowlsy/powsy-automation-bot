import { BOT_IDS } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { isWalkable, OFFICE_MAP } from "../src/office/map";
import { findPath } from "../src/office/path";

const BLOCKED = [
  [0, 1], [1, 1], [2, 1], [3, 1], [5, 1], [7, 1], [9, 1], [10, 0], [11, 0], [13, 1], [13, 5], [14, 5],
  [14, 9], [15, 9], [14, 10], [15, 10], [2, 6], [3, 6], [2, 9], [4, 10], [9, 6], [10, 6],
  [5, 8], [6, 8], [5, 9], [6, 9], [8, 11], [9, 11], [0, 11],
] as const;

const places = [...BOT_IDS.map((id) => OFFICE_MAP.stands[id].tile), ...OFFICE_MAP.spots.map((s) => s.tile)];

describe("office map", () => {
  it("is 16 by 12 with exactly the furniture tiles blocked", () => {
    expect([OFFICE_MAP.cols, OFFICE_MAP.rows]).toEqual([16, 12]);
    const blocked: string[] = [];
    for (let x = 0; x < 16; x += 1) for (let y = 0; y < 12; y += 1) if (!isWalkable({ x, y })) blocked.push(`${x},${y}`);
    expect(blocked.sort()).toEqual(BLOCKED.map(([x, y]) => `${x},${y}`).sort());
  });

  it("treats tiles off the grid as not walkable", () => {
    for (const tile of [{ x: -1, y: 0 }, { x: 16, y: 0 }, { x: 0, y: 12 }, { x: 1.5, y: 2 }]) expect(isWalkable(tile)).toBe(false);
  });

  it("has walkable stands and spots, each reachable from each other", () => {
    for (const from of places) {
      expect(isWalkable(from)).toBe(true);
      for (const to of places) {
        if (from.x === to.x && from.y === to.y) continue;
        expect(findPath(OFFICE_MAP, from, to).at(-1)).toEqual(to);
      }
    }
  });

  it("lists the stands, spots and default spots", () => {
    expect(OFFICE_MAP.stands.loader.tile).toEqual({ x: 2, y: 2 });
    expect(OFFICE_MAP.stands.posting).toEqual({ tile: { x: 13, y: 9 }, faces: "east" });
    expect(OFFICE_MAP.spots).toHaveLength(8);
    expect(OFFICE_MAP.spots.find((s) => s.id === "sofa-left")).toEqual({ id: "sofa-left", tile: { x: 2, y: 7 }, pose: "sit" });
    expect(BOT_IDS.map((id) => OFFICE_MAP.defaultSpots[id])).toEqual(["sofa-left", "sofa-right", "beanbag", "pool-side", "pool-end", "bar", "arcade-left"]);
  });

  it("gives every zone and blocked item an owner", () => {
    expect(OFFICE_MAP.zones.find((z) => z.owner === "lounge")).toEqual({ owner: "lounge", x0: 0, x1: 10, y0: 5, y1: 11 });
    expect(OFFICE_MAP.zones).toHaveLength(8);
    expect(OFFICE_MAP.blocked.find((b) => b.id === "conveyor")?.zone).toBe("loader");
  });
});
