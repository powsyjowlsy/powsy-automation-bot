// Whole-pixel drawing. Everything ends up as fillRect on integers, so edges stay crisp
// and shapes that share an edge never leave a seam.
import { tileToScreen, type Point } from "../geometry";
import type { Shades } from "../palette";

export type Ctx = CanvasRenderingContext2D;

/** A grid position (tiles, fractions allowed) raised `lift` pixels off the floor. */
export function isoPoint(tileX: number, tileY: number, lift = 0): Point {
  const floor = tileToScreen({ x: tileX, y: tileY });
  return { x: floor.x, y: floor.y - lift };
}

export function rect(ctx: Ctx, x: number, y: number, width: number, height: number, colour: string): void {
  ctx.fillStyle = colour;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(width), Math.round(height));
}

/** Where the polygon's edges cross a horizontal line, left to right. */
function crossings(points: readonly Point[], y: number): number[] {
  const xs: number[] = [];
  let previous = points.at(-1);
  for (const point of points) {
    if (previous !== undefined && previous.y <= y !== point.y <= y) {
      // Always from the upper end, so two polygons get the same number for a shared edge.
      const [top, bottom] = previous.y < point.y ? [previous, point] : [point, previous];
      xs.push(top.x + ((y - top.y) * (bottom.x - top.x)) / (bottom.y - top.y));
    }
    previous = point;
  }
  return xs.sort((a, b) => a - b);
}

/** Fills the pixels whose centres lie inside, one row at a time. */
export function fillPoly(ctx: Ctx, points: readonly Point[], colour: string): void {
  const ys = points.map((p) => p.y);
  const last = Math.ceil(Math.max(...ys));
  ctx.fillStyle = colour;
  for (let row = Math.floor(Math.min(...ys)); row < last; row += 1) {
    const xs = crossings(points, row + 0.5);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.ceil((xs[i] ?? 0) - 0.5);
      const to = Math.ceil((xs[i + 1] ?? 0) - 0.5);
      if (to > from) ctx.fillRect(from, row, to - from, 1);
    }
  }
}

/** A flat patch of floor, table top or similar, given in tiles. */
export function isoQuad(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, lift: number, colour: string): void {
  fillPoly(ctx, [isoPoint(x0, y0, lift), isoPoint(x1, y0, lift), isoPoint(x1, y1, lift), isoPoint(x0, y1, lift)], colour);
}

export function isoTile(ctx: Ctx, tileX: number, tileY: number, colour: string): void {
  isoQuad(ctx, tileX, tileY, tileX + 1, tileY + 1, 0, colour);
}

/** An upright patch on a surface facing front-left: along x at a fixed tile y, between two heights. */
export function faceLeft(ctx: Ctx, x0: number, x1: number, y: number, low: number, high: number, colour: string): void {
  fillPoly(ctx, [isoPoint(x0, y, high), isoPoint(x1, y, high), isoPoint(x1, y, low), isoPoint(x0, y, low)], colour);
}

/** The same facing front-right: along y at a fixed tile x. */
export function faceRight(ctx: Ctx, x: number, y0: number, y1: number, low: number, high: number, colour: string): void {
  fillPoly(ctx, [isoPoint(x, y0, high), isoPoint(x, y1, high), isoPoint(x, y1, low), isoPoint(x, y0, low)], colour);
}

/** A block standing on (or `lift` above) the floor, `w` by `d` tiles and `height` pixels tall. */
export function isoBox(ctx: Ctx, x: number, y: number, w: number, d: number, height: number, colours: Shades, lift = 0): void {
  faceLeft(ctx, x, x + w, y + d, lift, lift + height, colours.left);
  faceRight(ctx, x + w, y, y + d, lift, lift + height, colours.right);
  isoQuad(ctx, x, y, x + w, y + d, lift + height, colours.top);
}

function halfWidth(rx: number, ry: number, dy: number): number {
  const share = dy / (ry + 0.5);
  return Math.floor((rx + 0.5) * Math.sqrt(Math.max(0, 1 - share * share)));
}

export function ellipse(ctx: Ctx, cx: number, cy: number, rx: number, ry: number, colour: string): void {
  for (let dy = -ry; dy <= ry; dy += 1) {
    const half = halfWidth(rx, ry, dy);
    rect(ctx, cx - half, cy + dy, half * 2 + 1, 1, colour);
  }
}

export function disc(ctx: Ctx, cx: number, cy: number, r: number, colour: string): void {
  ellipse(ctx, cx, cy, r, r, colour);
}

/** A one pixel outline of an ellipse (a circle when rx equals ry). */
export function ring(ctx: Ctx, cx: number, cy: number, rx: number, ry: number, colour: string): void {
  for (let dy = -ry; dy <= ry; dy += 1) {
    const half = halfWidth(rx, ry, dy);
    const next = Math.abs(dy) === ry ? -1 : halfWidth(rx, ry, Math.abs(dy) + 1);
    const run = Math.max(1, half - next);
    if (next < 0) rect(ctx, cx - half, cy + dy, half * 2 + 1, 1, colour);
    else {
      rect(ctx, cx - half, cy + dy, run, 1, colour);
      rect(ctx, cx + half - run + 1, cy + dy, run, 1, colour);
    }
  }
}

export function line(ctx: Ctx, fromX: number, fromY: number, toX: number, toY: number, colour: string): void {
  let x = Math.round(fromX);
  let y = Math.round(fromY);
  const endX = Math.round(toX);
  const endY = Math.round(toY);
  const dx = Math.abs(endX - x);
  const dy = -Math.abs(endY - y);
  const stepX = x < endX ? 1 : -1;
  const stepY = y < endY ? 1 : -1;
  let error = dx + dy;
  ctx.fillStyle = colour;
  for (;;) {
    ctx.fillRect(x, y, 1, 1);
    if (x === endX && y === endY) return;
    const twice = 2 * error;
    if (twice >= dy) {
      error += dy;
      x += stepX;
    }
    if (twice <= dx) {
      error += dx;
      y += stepY;
    }
  }
}
