// Everything that does not move: floor, walls and furniture, painted back to front.
import { SCENE_HEIGHT, SCENE_WIDTH } from "../geometry";
import { OFFICE_MAP, type ZoneOwner } from "../map";
import { darken, isTransparent, lighten, withAlpha, type OfficePalette } from "../palette";
import * as work from "./furniture";
import * as lounge from "./lounge";
import { faceLeft, faceRight, fillPoly, isoPoint, isoQuad, isoTile, line, rect, type Ctx } from "./pixels";

const WALL_HEIGHT = 40;
const SLAB = 6;

function zoneAt(x: number, y: number): ZoneOwner | null {
  return OFFICE_MAP.zones.find((z) => x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1)?.owner ?? null;
}

function floor(ctx: Ctx, palette: OfficePalette): void {
  const { cols, rows } = OFFICE_MAP;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const owner = zoneAt(x, y);
      const even = (x + y) % 2 === 0;
      isoTile(ctx, x, y, owner === null && even ? palette.floor : palette.floorAlt);
      if (owner === null) continue;
      isoTile(ctx, x, y, withAlpha(owner === "lounge" ? palette.fabric : palette.bots[owner], 0.14));
      if (even) isoTile(ctx, x, y, withAlpha(palette.floor, 0.35));
    }
  }
  // A rug in front of the sofa.
  isoQuad(ctx, 1.6, 6.9, 4.4, 9, 0, withAlpha(palette.fabric, 0.45));
  isoQuad(ctx, 1.8, 7.1, 4.2, 8.8, 0, withAlpha(palette.floor, 0.4));
  isoQuad(ctx, 2, 7.3, 4, 8.6, 0, withAlpha(palette.fabric, 0.35));
  // The two front edges give the floor some thickness.
  faceLeft(ctx, 0, cols, rows, -SLAB, 0, darken(palette.floorAlt, 0.22));
  faceRight(ctx, cols, 0, rows, -SLAB, 0, darken(palette.floorAlt, 0.36));
}

type Wall = (from: number, to: number, low: number, high: number, colour: string) => void;

function windowOn(ctx: Ctx, wall: Wall, at: number, palette: OfficePalette): void {
  const night = !isTransparent(palette.glow);
  const sky = night ? darken(palette.screen, 0.72) : lighten(palette.screen, 0.55);
  const frame = night ? lighten(palette.wall, 0.25) : "#ffffff";
  wall(at, at + 1.9, 12, 34, frame);
  wall(at + 0.1, at + 1.8, 14, 32, sky);
  wall(at + 0.1, at + 1.8, 14, 19, night ? darken(sky, 0.25) : lighten(palette.ok, 0.5));
  wall(at + 0.9, at + 1, 14, 32, frame);
  wall(at + 0.1, at + 1.8, 23, 24, frame);
  wall(at - 0.1, at + 2, 10, 12, darken(frame, 0.2));
}

/** A few lights in the night sky, kept inside the panes. */
function stars(ctx: Ctx, at: { x: number; y: number }, palette: OfficePalette): void {
  if (isTransparent(palette.glow)) return;
  rect(ctx, at.x - 6, at.y - 2, 1, 1, palette.neon);
  rect(ctx, at.x + 7, at.y + 1, 1, 1, "#ffffff");
  rect(ctx, at.x - 9, at.y + 2, 1, 1, "#ffffff");
}

function walls(ctx: Ctx, palette: OfficePalette): void {
  const { cols, rows } = OFFICE_MAP;
  const back: Wall = (from, to, low, high, colour) => {
    faceLeft(ctx, from, to, 0, low, high, colour);
  };
  const side: Wall = (from, to, low, high, colour) => {
    faceRight(ctx, 0, from, to, low, high, colour);
  };
  back(0, cols, 0, WALL_HEIGHT, palette.wall);
  side(0, rows, 0, WALL_HEIGHT, palette.wallSide);
  back(0, cols, 0, 4, darken(palette.wall, 0.2));
  side(0, rows, 0, 4, darken(palette.wallSide, 0.2));
  // The top of each wall, seen from above.
  isoQuad(ctx, -0.25, -0.25, cols, 0, WALL_HEIGHT, lighten(palette.wall, 0.2));
  isoQuad(ctx, -0.25, 0, 0, rows, WALL_HEIGHT, lighten(palette.wallSide, 0.2));
  faceRight(ctx, cols, -0.25, 0, 0, WALL_HEIGHT, darken(palette.wall, 0.3));
  faceLeft(ctx, -0.25, 0, rows, 0, WALL_HEIGHT, darken(palette.wallSide, 0.3));
  const corner = isoPoint(0, 0, WALL_HEIGHT);
  line(ctx, corner.x, corner.y, corner.x, corner.y + WALL_HEIGHT - 1, darken(palette.wallSide, 0.15));
  for (const x of [2, 7]) {
    windowOn(ctx, back, x, palette);
    stars(ctx, isoPoint(x + 0.95, 0, 28), palette);
  }
  for (const y of [2, 7.5]) {
    windowOn(ctx, side, y, palette);
    stars(ctx, isoPoint(0, y + 0.95, 28), palette);
  }
}

/** A short shadow where the walls meet the floor. */
function wallShade(ctx: Ctx, palette: OfficePalette): void {
  fillPoly(ctx, [isoPoint(0, 0), isoPoint(OFFICE_MAP.cols, 0), isoPoint(OFFICE_MAP.cols, 0.2), isoPoint(0.2, 0.2), isoPoint(0.2, OFFICE_MAP.rows), isoPoint(0, OFFICE_MAP.rows)], palette.shadow);
}

export function drawBackground(ctx: Ctx, palette: OfficePalette): void {
  ctx.clearRect(0, 0, SCENE_WIDTH, SCENE_HEIGHT);
  floor(ctx, palette);
  walls(ctx, palette);
  wallShade(ctx, palette);
  work.wallCalendar(ctx, palette);
  work.conveyor(ctx, palette);
  work.editingDesk(ctx, palette);
  work.reviewDesk(ctx, palette);
  work.bookshelves(ctx, palette);
  work.studyDesk(ctx, palette);
  lounge.sofa(ctx, palette);
  lounge.plant(ctx, palette);
  work.schedulerDesk(ctx, palette);
  lounge.beanbag(ctx, 2, 9, palette.bots.editor);
  lounge.miniBar(ctx, palette);
  lounge.poolTable(ctx, palette);
  lounge.beanbag(ctx, 4, 10, palette.bots.manager);
  work.commandDesk(ctx, palette);
  lounge.arcade(ctx, palette);
  work.launchpad(ctx, palette);
}
