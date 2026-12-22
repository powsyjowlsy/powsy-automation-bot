// Isometric 2:1 projection and the scaling of the scene into its CSS box.

export interface Point {
  readonly x: number;
  readonly y: number;
}

export const TILE_WIDTH = 32;
export const TILE_HEIGHT = 16;
export const SCENE_WIDTH = 480;
export const SCENE_HEIGHT = 300;
/** Top corner of tile (0, 0). */
export const ORIGIN: Point = { x: 208, y: 56 };

const ASPECT = SCENE_WIDTH / SCENE_HEIGHT;
const MAX_DPR = 2;
const NO_OFFSET: Point = { x: 0, y: 0 };

/** Top corner of a tile's diamond in scene pixels. Fractional tiles are fine. */
export function tileToScreen(tile: Point): Point {
  return {
    x: (tile.x - tile.y) * (TILE_WIDTH / 2) + ORIGIN.x,
    y: (tile.x + tile.y) * (TILE_HEIGHT / 2) + ORIGIN.y,
  };
}

/** Whole multiples from 1 up (crisp pixels), the exact ratio below. */
export function sceneScale(cssWidth: number): number {
  const scale = cssWidth > 0 ? cssWidth / SCENE_WIDTH : 0;
  return scale >= 1 ? Math.floor(scale) : scale;
}

/** Where the drawn scene starts inside its CSS box, so that it sits in the middle. */
export function sceneOffset(cssWidth: number): Point {
  const width = Math.max(0, cssWidth);
  const scale = sceneScale(width);
  return {
    x: Math.max(0, (width - SCENE_WIDTH * scale) / 2),
    y: Math.max(0, (width / ASPECT - SCENE_HEIGHT * scale) / 2),
  };
}

export function backingSize(cssWidth: number, dpr: number): { width: number; height: number } {
  const width = Math.max(0, cssWidth);
  const ratio = Math.min(MAX_DPR, dpr > 0 ? dpr : 1);
  return { width: Math.round(width * ratio), height: Math.round((width / ASPECT) * ratio) };
}

/** A scene point in CSS pixels, for the HTML laid over the canvas. */
export function screenToCss(point: Point, scale: number, offset: Point = NO_OFFSET): Point {
  return { x: point.x * scale + offset.x, y: point.y * scale + offset.y };
}
