import { BOT_IDS, type BotId } from "@powsy/shared";

export type LayoutMode = "row" | "two-rows" | "column";
export type Side = "top" | "right" | "bottom" | "left";

export interface NodePlacement {
  readonly x: number;
  readonly y: number;
  /** Where the edge from the previous bot comes in. */
  readonly target: Side;
  /** Where the edge to the next bot leaves. */
  readonly source: Side;
}

export interface CanvasLayout {
  readonly mode: LayoutMode;
  readonly nodeWidth: number;
  readonly nodeHeight: number;
  readonly height: number;
  readonly places: Readonly<Record<BotId, NodePlacement>>;
}

export const ROW_MIN_VIEWPORT = 1180;
export const COLUMN_MAX_VIEWPORT = 768;

export function layoutModeFor(viewportWidth: number): LayoutMode {
  if (viewportWidth >= ROW_MIN_VIEWPORT) return "row";
  if (viewportWidth > COLUMN_MAX_VIEWPORT) return "two-rows";
  return "column";
}

const NODE_HEIGHT: Record<LayoutMode, number> = { row: 188, "two-rows": 188, column: 148 };
const GAP_X: Record<LayoutMode, number> = { row: 24, "two-rows": 32, column: 0 };
const GAP_Y: Record<LayoutMode, number> = { row: 0, "two-rows": 56, column: 32 };
const MIN_NODE_WIDTH = 120;

/**
 * Fixed node positions, in pipeline order. Two rows snake: the second row runs
 * right to left under the first, so each edge stays short.
 */
export function computeLayout(viewportWidth: number, containerWidth: number): CanvasLayout {
  const mode = layoutModeFor(viewportWidth);
  const width = Math.max(MIN_NODE_WIDTH, Math.floor(containerWidth));
  const h = NODE_HEIGHT[mode];
  const gx = GAP_X[mode];
  const gy = GAP_Y[mode];
  const places = {} as Record<BotId, NodePlacement>;

  if (mode === "row") {
    const w = Math.max(MIN_NODE_WIDTH, Math.floor((width - gx * (BOT_IDS.length - 1)) / BOT_IDS.length));
    BOT_IDS.forEach((id, i) => {
      places[id] = { x: i * (w + gx), y: 0, target: "left", source: "right" };
    });
    return { mode, nodeWidth: w, nodeHeight: h, height: h, places };
  }

  if (mode === "two-rows") {
    const perRow = 4;
    const w = Math.max(MIN_NODE_WIDTH, Math.floor((width - gx * (perRow - 1)) / perRow));
    BOT_IDS.forEach((id, i) => {
      if (i < perRow) {
        const last = i === perRow - 1;
        places[id] = { x: i * (w + gx), y: 0, target: "left", source: last ? "bottom" : "right" };
      } else {
        const col = perRow - 1 - (i - perRow);
        const first = i === perRow;
        places[id] = { x: col * (w + gx), y: h + gy, target: first ? "top" : "right", source: "left" };
      }
    });
    return { mode, nodeWidth: w, nodeHeight: h, height: h * 2 + gy, places };
  }

  BOT_IDS.forEach((id, i) => {
    places[id] = { x: 0, y: i * (h + gy), target: "top", source: "bottom" };
  });
  return { mode, nodeWidth: width, nodeHeight: h, height: BOT_IDS.length * h + (BOT_IDS.length - 1) * gy, places };
}
