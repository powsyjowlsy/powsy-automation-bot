import { BOT_IDS } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { computeLayout, layoutModeFor } from "../src/views/layout";

describe("layoutModeFor", () => {
  it("uses one row from 1180px, two rows from 769px, one column at 768px or less", () => {
    expect(layoutModeFor(1180)).toBe("row");
    expect(layoutModeFor(1179)).toBe("two-rows");
    expect(layoutModeFor(769)).toBe("two-rows");
    expect(layoutModeFor(768)).toBe("column");
    expect(layoutModeFor(320)).toBe("column");
  });
});

describe("computeLayout", () => {
  it("puts all 7 bots on one row, left to right, inside the container", () => {
    const l = computeLayout(1400, 1200);
    const xs = BOT_IDS.map((id) => l.places[id].x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(BOT_IDS.map((id) => l.places[id].y))).toEqual(new Set([0]));
    expect(l.places.posting.x + l.nodeWidth).toBeLessThanOrEqual(1200);
  });

  it("gives a row node room for a two-line name, its state, the AI mark and the phase 5 note", () => {
    expect(computeLayout(1400, 1200).nodeHeight).toBe(204);
    expect(computeLayout(1000, 900).nodeHeight).toBe(204);
    expect(computeLayout(375, 330).nodeHeight).toBe(148);
  });

  it("snakes 4 + 3 with the turn under SEO Caption", () => {
    const l = computeLayout(1000, 900);
    expect(l.places.seo.source).toBe("bottom");
    expect(l.places.scheduler).toMatchObject({ x: l.places.seo.x, target: "top", source: "left" });
    expect(l.places.manager.x).toBeLessThan(l.places.scheduler.x);
    expect(l.places.posting.x).toBeLessThan(l.places.manager.x);
    expect(l.places.posting.x).toBe(l.places.editor.x);
    expect(l.places.seo.x + l.nodeWidth).toBeLessThanOrEqual(900);
  });

  it("stacks one column at phone widths with no overlap", () => {
    const l = computeLayout(375, 330);
    expect(l.nodeWidth).toBe(330);
    BOT_IDS.forEach((id, i) => {
      expect(l.places[id].x).toBe(0);
      if (i > 0) {
        const prev = BOT_IDS[i - 1];
        if (prev !== undefined) expect(l.places[id].y).toBeGreaterThanOrEqual(l.places[prev].y + l.nodeHeight);
      }
    });
    expect(l.height).toBe(l.places.posting.y + l.nodeHeight);
  });
});
