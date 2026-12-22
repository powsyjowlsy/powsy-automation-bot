// The bots: a floating cube with a face and one accessory per role.
import { BOT_IDS, type BotId } from "@powsy/shared";
import type { Point } from "../geometry";
import { OFFICE_MAP, type Spot } from "../map";
import { botPosition } from "../movement";
import { darken, isTransparent, lighten, shadesOf, type OfficePalette, type Shades } from "../palette";
import type { OfficeBot } from "../types";
import { disc, ellipse, fillPoly, isoPoint, line, rect, ring, type Ctx } from "./pixels";

const HALF_WIDTH = 10;
const HALF_DEPTH = 5;
const SIDE = 12;
/** Centre of the cube above the floor point: half its height and the 6 px it floats. */
const CENTRE_LIFT = 12;
const DROP = 3;
const BOB_PX = 2;
const BOB_MS = 2400;
const WHITE = "#ffffff";
/** The middle of the pool table, in tiles. */
const POOL = { x: 6, y: 9 } as const;

/** The spot the bot has arrived at, if any. */
export function restingSpot(bot: OfficeBot): Spot | undefined {
  return bot.mode === "lounge" ? OFFICE_MAP.spots.find((s) => s.id === bot.spot) : undefined;
}

function floorPoint(bot: OfficeBot): Point {
  const tile = botPosition(bot);
  return isoPoint(tile.x + 0.5, tile.y + 0.5);
}

/** The centre of the cube in scene pixels, for drawing and for the HTML laid over it. */
export function botScreenPoint(bot: OfficeBot, tMs: number, reducedMotion: boolean): Point {
  const floor = floorPoint(bot);
  const sitting = restingSpot(bot)?.pose === "sit";
  const phase = (BOT_IDS.indexOf(bot.id) * 2 * Math.PI) / BOT_IDS.length;
  const bob = sitting || reducedMotion ? 0 : BOB_PX * Math.sin((2 * Math.PI * tMs) / BOB_MS + phase);
  const drop = (sitting ? DROP : 0) + (bot.state === "error" ? DROP : 0);
  return { x: Math.round(floor.x), y: Math.round(floor.y - CENTRE_LIFT + bob) + drop };
}

const shadeCache = new WeakMap<OfficePalette, Map<BotId, Shades>>();

function shadesFor(palette: OfficePalette, id: BotId): Shades {
  let byBot = shadeCache.get(palette);
  if (byBot === undefined) {
    byBot = new Map(BOT_IDS.map((bot) => [bot, shadesOf(palette.bots[bot])]));
    shadeCache.set(palette, byBot);
  }
  return byBot.get(id) ?? shadesOf(palette.bots[id]);
}

function cube(ctx: Ctx, x: number, y: number, shades: Shades): void {
  const crown = y - SIDE / 2;
  const back = { x, y: crown - HALF_DEPTH };
  const right = { x: x + HALF_WIDTH, y: crown };
  const front = { x, y: crown + HALF_DEPTH };
  const left = { x: x - HALF_WIDTH, y: crown };
  const down = (p: Point): Point => ({ x: p.x, y: p.y + SIDE });
  fillPoly(ctx, [left, front, down(front), down(left)], shades.left);
  fillPoly(ctx, [front, right, down(right), down(front)], shades.right);
  fillPoly(ctx, [back, right, front, left], shades.top);
}

/** Eyes and mouth follow the slope of the front-left side. */
function face(ctx: Ctx, x: number, y: number, palette: OfficePalette, closed: boolean): void {
  const eyeHeight = closed ? 1 : 2;
  const lower = closed ? 1 : 0;
  rect(ctx, x - 8, y - 2 + lower, 2, eyeHeight, palette.face);
  rect(ctx, x - 4, y + lower, 2, eyeHeight, palette.face);
  rect(ctx, x - 7, y + 3, 2, 1, palette.face);
  rect(ctx, x - 5, y + 4, 2, 1, palette.face);
}

/** Thin metal parts: darker than the floor by day, lighter than it by night. */
function trim(palette: OfficePalette): string {
  return isTransparent(palette.glow) ? darken(palette.metal, 0.35) : lighten(palette.metal, 0.35);
}

type Accessory = (ctx: Ctx, x: number, y: number, palette: OfficePalette) => void;

const ACCESSORIES: Readonly<Record<BotId, Accessory>> = {
  loader(ctx, x, y, palette) {
    const hat = palette.neon;
    rect(ctx, x - 4, y - 14, 8, 1, lighten(hat, 0.45));
    rect(ctx, x - 4, y - 13, 8, 3, hat);
    rect(ctx, x - 7, y - 10, 14, 2, darken(hat, 0.2));
    rect(ctx, x - 7, y - 8, 14, 1, darken(hat, 0.45));
  },
  editor(ctx, x, y, palette) {
    const band = trim(palette);
    line(ctx, x - 11, y - 5, x - 8, y - 11, band);
    line(ctx, x - 8, y - 11, x - 3, y - 14, band);
    line(ctx, x - 3, y - 14, x + 2, y - 14, band);
    line(ctx, x + 2, y - 14, x + 7, y - 11, band);
    line(ctx, x + 7, y - 11, x + 10, y - 5, band);
    for (const cup of [x - 12, x + 9]) {
      rect(ctx, cup, y - 5, 3, 6, band);
      rect(ctx, cup + 1, y - 4, 1, 4, palette.metal);
    }
  },
  rvs(ctx, x, y, palette) {
    disc(ctx, x + 10, y + 1, 3, lighten(palette.screen, 0.6));
    ring(ctx, x + 10, y + 1, 3, 3, trim(palette));
    line(ctx, x + 12, y + 4, x + 15, y + 7, trim(palette));
    line(ctx, x + 13, y + 4, x + 15, y + 6, palette.metal);
  },
  seo(ctx, x, y, palette) {
    for (const [left, top] of [[x - 9, y - 3], [x - 5, y - 1]] as const) {
      rect(ctx, left, top, 4, 4, palette.face);
      rect(ctx, left + 1, top + 1, 2, 2, WHITE);
      rect(ctx, left + 2, top + 1, 1, 2, palette.face);
    }
    rect(ctx, x - 10, y - 3, 1, 1, palette.face);
    rect(ctx, x - 1, y, 1, 1, palette.face);
  },
  scheduler(ctx, x, y, palette) {
    disc(ctx, x, y - 6, 4, WHITE);
    ring(ctx, x, y - 6, 4, 4, palette.face);
    line(ctx, x, y - 6, x, y - 8, palette.face);
    line(ctx, x, y - 6, x + 2, y - 6, palette.face);
  },
  manager(ctx, x, y, palette) {
    const band = trim(palette);
    line(ctx, x - 10, y - 7, x - 4, y - 12, band);
    line(ctx, x - 4, y - 12, x + 4, y - 12, band);
    line(ctx, x + 4, y - 12, x + 10, y - 7, band);
    rect(ctx, x - 12, y - 5, 3, 6, band);
    line(ctx, x - 11, y + 1, x - 9, y + 6, band);
    line(ctx, x - 9, y + 6, x - 6, y + 7, band);
    rect(ctx, x - 5, y + 6, 3, 2, palette.face);
  },
  posting(ctx, x, y, palette) {
    rect(ctx, x, y - 16, 1, 9, trim(palette));
    disc(ctx, x, y - 17, 2, palette.neon);
    rect(ctx, x - 1, y - 18, 1, 1, WHITE);
  },
};

function cue(ctx: Ctx, x: number, y: number, palette: OfficePalette): void {
  const table = isoPoint(POOL.x, POOL.y, 11);
  const length = Math.hypot(table.x - x, table.y - y) || 1;
  const ux = (table.x - x) / length;
  const uy = (table.y - y) / length;
  const along = (d: number): Point => ({ x: x + ux * d, y: y + 3 + uy * d });
  const [butt, grip, tip] = [along(4), along(11), along(21)];
  line(ctx, butt.x, butt.y, grip.x, grip.y, darken(palette.wood, 0.3));
  line(ctx, grip.x, grip.y, tip.x, tip.y, lighten(palette.wood, 0.35));
  rect(ctx, tip.x, tip.y, 1, 1, WHITE);
}

export function drawBot(ctx: Ctx, bot: OfficeBot, palette: OfficePalette, tMs: number, reducedMotion: boolean): void {
  const floor = floorPoint(bot);
  const { x, y } = botScreenPoint(bot, tMs, reducedMotion);
  ellipse(ctx, Math.round(floor.x), Math.round(floor.y), 9, 4, palette.shadow);
  cube(ctx, x, y, shadesFor(palette, bot.id));
  face(ctx, x, y, palette, bot.state === "error");
  ACCESSORIES[bot.id](ctx, x, y, palette);
  if (bot.doneDot) {
    disc(ctx, x, y - 22, 2, WHITE);
    disc(ctx, x, y - 22, 1, palette.ok);
  }
  const spot = restingSpot(bot);
  if (spot?.pose === "play" && spot.id.startsWith("pool")) cue(ctx, x, y, palette);
}
