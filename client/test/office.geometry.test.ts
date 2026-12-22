import { describe, expect, it } from "vitest";
import { backingSize, ORIGIN, sceneOffset, sceneScale, SCENE_HEIGHT, SCENE_WIDTH, screenToCss, TILE_HEIGHT, TILE_WIDTH, tileToScreen } from "../src/office/geometry";

describe("tileToScreen", () => {
  it("projects the grid corners", () => {
    expect(tileToScreen({ x: 0, y: 0 })).toEqual({ x: 208, y: 56 });
    expect(tileToScreen({ x: 15, y: 0 })).toEqual({ x: 448, y: 176 });
    expect(tileToScreen({ x: 0, y: 11 })).toEqual({ x: 32, y: 144 });
    expect(tileToScreen({ x: 15, y: 11 })).toEqual({ x: 272, y: 264 });
  });

  it("accepts fractional tiles", () => {
    expect(tileToScreen({ x: 1.5, y: 0.5 })).toEqual({ x: 224, y: 72 });
  });

  it("exports the scene sizes", () => {
    expect([TILE_WIDTH, TILE_HEIGHT, SCENE_WIDTH, SCENE_HEIGHT]).toEqual([32, 16, 480, 300]);
    expect(ORIGIN).toEqual({ x: 208, y: 56 });
  });
});

describe("scale and size", () => {
  it("floors the scale from 1 up and keeps it fractional below", () => {
    expect(sceneScale(343)).toBeCloseTo(343 / 480);
    expect(sceneScale(480)).toBe(1);
    expect(sceneScale(1000)).toBe(2);
    expect(sceneScale(1280)).toBe(2);
  });

  it("centres a scene smaller than its box", () => {
    expect(sceneOffset(1000)).toEqual({ x: 20, y: 12.5 });
    expect(sceneOffset(480)).toEqual({ x: 0, y: 0 });
    expect(sceneOffset(343).x).toBeCloseTo(0);
    expect(sceneOffset(343).y).toBeCloseTo(0);
  });

  it("sizes the backing store with the pixel ratio capped at 2", () => {
    expect(backingSize(480, 1)).toEqual({ width: 480, height: 300 });
    expect(backingSize(343, 2)).toEqual({ width: 686, height: 429 });
    expect(backingSize(480, 3)).toEqual({ width: 960, height: 600 });
    expect(backingSize(480, 0)).toEqual({ width: 480, height: 300 });
  });

  it("maps scene points to css points", () => {
    expect(screenToCss({ x: 10, y: 20 }, 2)).toEqual({ x: 20, y: 40 });
    expect(screenToCss({ x: 10, y: 20 }, 2, { x: 20, y: 12.5 })).toEqual({ x: 40, y: 52.5 });
  });

  it("stays at zero for a width of 0", () => {
    expect(sceneScale(0)).toBe(0);
    expect(sceneOffset(0)).toEqual({ x: 0, y: 0 });
    expect(backingSize(0, 2)).toEqual({ width: 0, height: 0 });
    expect(screenToCss({ x: 10, y: 20 }, sceneScale(0), sceneOffset(0))).toEqual({ x: 0, y: 0 });
  });
});
