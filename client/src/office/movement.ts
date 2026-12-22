// Where a bot is heading and how it gets there, one tile at a time.
import type { BotState } from "@powsy/shared";
import { PHASE_5_BOTS } from "../lib/botWords";
import { OFFICE_MAP, type Tile } from "./map";
import { findPath } from "./path";
import type { OfficeBot, OfficeMode } from "./types";

const WALK_TILES_PER_S = 2;
const RUSH_TILES_PER_S = 4;

/** What a bot acts out. The two phase 5 bots stay in the lounge whatever their state says. */
export function behaviour(bot: Pick<OfficeBot, "id" | "state">): BotState {
  return PHASE_5_BOTS.has(bot.id) ? "idle" : bot.state;
}

export function spotTile(spotId: string): Tile | undefined {
  return OFFICE_MAP.spots.find((s) => s.id === spotId)?.tile;
}

const sameTile = (a: Tile, b: Tile): boolean => a.x === b.x && a.y === b.y;

/** The lounge spot it holds, or its desk when it holds none. */
function target(bot: OfficeBot): Tile {
  return (bot.spot === null ? undefined : spotTile(bot.spot)) ?? OFFICE_MAP.stands[bot.id].tile;
}

function modeOf(bot: OfficeBot): OfficeMode {
  if (bot.next !== null || !sameTile(bot.tile, target(bot))) return "walking";
  return bot.spot === null ? "desk" : "lounge";
}

/** Plans again only when the target moved. A step already under way is finished first. */
function replan(bot: OfficeBot): OfficeBot {
  const goal = target(bot);
  if (sameTile(bot.path.at(-1) ?? bot.next ?? bot.tile, goal)) return bot;
  const path = findPath(OFFICE_MAP, bot.next ?? bot.tile, goal);
  if (bot.next !== null) return { ...bot, path };
  const [next = null, ...rest] = path;
  return { ...bot, next, path: rest, progress: 0 };
}

function walk(bot: OfficeBot, tiles: number): OfficeBot {
  let { tile, next, progress, path } = bot;
  let left = tiles;
  while (next !== null && left > 0) {
    const remaining = 1 - progress;
    if (left < remaining) {
      progress += left;
      break;
    }
    left -= remaining;
    tile = next;
    next = path[0] ?? null;
    path = path.slice(1);
    progress = 0;
  }
  return { ...bot, tile, next, progress, path };
}

/** One step towards the target; with reduced motion the bot is simply there. */
export function move(bot: OfficeBot, dtMs: number, reducedMotion: boolean): OfficeBot {
  let moved: OfficeBot;
  if (reducedMotion) {
    moved = { ...bot, tile: target(bot), next: null, path: [], progress: 0 };
  } else {
    // Bots rush to their desks and stroll everywhere else.
    const speed = bot.spot === null ? RUSH_TILES_PER_S : WALK_TILES_PER_S;
    moved = walk(replan(bot), (speed * dtMs) / 1000);
  }
  return { ...moved, mode: modeOf(moved) };
}

/** Fractional tile coordinates for drawing. */
export function botPosition(bot: OfficeBot): { x: number; y: number } {
  const { tile, next, progress } = bot;
  if (next === null) return { x: tile.x, y: tile.y };
  return { x: tile.x + (next.x - tile.x) * progress, y: tile.y + (next.y - tile.y) * progress };
}
