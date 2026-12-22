// The office floor plan: furniture, zones, work desks and lounge spots, in tile coordinates.
import type { BotId } from "@powsy/shared";

export interface Tile {
  readonly x: number;
  readonly y: number;
}

export type ZoneOwner = BotId | "lounge";
export type SpotPose = "sit" | "play" | "stand";

export interface BlockedItem {
  readonly id: string;
  readonly zone: ZoneOwner;
  readonly tiles: readonly Tile[];
}

export interface Zone {
  readonly owner: ZoneOwner;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

export interface Stand {
  readonly tile: Tile;
  readonly faces: "north-east" | "east";
}

export interface Spot {
  readonly id: string;
  readonly tile: Tile;
  readonly pose: SpotPose;
}

export interface OfficeMap {
  readonly cols: number;
  readonly rows: number;
  readonly blocked: readonly BlockedItem[];
  readonly zones: readonly Zone[];
  readonly stands: Readonly<Record<BotId, Stand>>;
  readonly spots: readonly Spot[];
  readonly defaultSpots: Readonly<Record<BotId, string>>;
}

const at = (x: number, y: number): Tile => ({ x, y });
const item = (id: string, zone: ZoneOwner, ...tiles: Tile[]): BlockedItem => ({ id, zone, tiles });
const zone = (owner: ZoneOwner, x0: number, x1: number, y0: number, y1: number): Zone => ({ owner, x0, x1, y0, y1 });
const desk = (x: number, y: number, faces: Stand["faces"] = "north-east"): Stand => ({ tile: at(x, y), faces });
const spot = (id: string, x: number, y: number, pose: SpotPose): Spot => ({ id, tile: at(x, y), pose });

export const OFFICE_MAP: OfficeMap = {
  cols: 16,
  rows: 12,
  blocked: [
    item("conveyor", "loader", at(0, 1), at(1, 1), at(2, 1), at(3, 1)),
    item("editing-desk", "editor", at(5, 1)),
    item("review-desk", "rvs", at(7, 1)),
    item("study-desk", "seo", at(9, 1)),
    item("bookshelves", "seo", at(10, 0), at(11, 0)),
    item("scheduler-desk", "scheduler", at(13, 1)),
    item("command-desk", "manager", at(13, 5), at(14, 5)),
    item("launchpad", "posting", at(14, 9), at(15, 9), at(14, 10), at(15, 10)),
    item("sofa", "lounge", at(2, 6), at(3, 6)),
    item("beanbags", "lounge", at(2, 9), at(4, 10)),
    item("mini-bar", "lounge", at(9, 6), at(10, 6)),
    item("pool-table", "lounge", at(5, 8), at(6, 8), at(5, 9), at(6, 9)),
    item("arcade", "lounge", at(8, 11), at(9, 11)),
    item("plant", "lounge", at(0, 11)),
  ],
  zones: [
    zone("loader", 0, 3, 0, 3),
    zone("editor", 4, 6, 0, 3),
    zone("rvs", 7, 7, 0, 3),
    zone("seo", 8, 11, 0, 3),
    zone("scheduler", 12, 15, 0, 3),
    zone("manager", 12, 15, 4, 7),
    zone("posting", 12, 15, 8, 11),
    zone("lounge", 0, 10, 5, 11),
  ],
  stands: {
    loader: desk(2, 2),
    editor: desk(5, 2),
    rvs: desk(7, 2),
    seo: desk(9, 2),
    scheduler: desk(13, 2),
    manager: desk(13, 6),
    posting: desk(13, 9, "east"),
  },
  spots: [
    spot("sofa-left", 2, 7, "sit"),
    spot("sofa-right", 3, 7, "sit"),
    spot("beanbag", 3, 9, "sit"),
    spot("pool-side", 7, 8, "play"),
    spot("pool-end", 5, 7, "play"),
    spot("arcade-left", 8, 10, "play"),
    spot("arcade-right", 9, 10, "play"),
    spot("bar", 9, 7, "stand"),
  ],
  defaultSpots: {
    loader: "sofa-left",
    editor: "sofa-right",
    rvs: "beanbag",
    seo: "pool-side",
    scheduler: "pool-end",
    manager: "bar",
    posting: "arcade-left",
  },
};

export function isWalkable(tile: Tile, map: OfficeMap = OFFICE_MAP): boolean {
  const { x, y } = tile;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= map.cols || y >= map.rows) return false;
  return !map.blocked.some((b) => b.tiles.some((t) => t.x === x && t.y === y));
}
