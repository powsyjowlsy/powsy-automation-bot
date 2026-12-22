// The work side of the office: belt, desks, shelves and the launchpad.
import { darken, isTransparent, lighten, shadesOf, type OfficePalette } from "../palette";
import { disc, ellipse, faceLeft, fillPoly, isoBox, isoPoint, isoQuad, line, rect, ring, type Ctx } from "./pixels";

const DESK_HEIGHT = 11;
export const PAPER = "#f4f1ea";

/** Draws with a soft halo in the dark theme; the light theme has a clear glow and no halo. */
export function glowing(ctx: Ctx, palette: OfficePalette, draw: () => void): void {
  if (isTransparent(palette.glow)) {
    draw();
    return;
  }
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = 8;
  draw();
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
}

function legs(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, height: number, colour: string): void {
  const shades = shadesOf(colour);
  for (const [x, y] of [[x0, y0], [x1 - 0.1, y0], [x0, y1 - 0.1], [x1 - 0.1, y1 - 0.1]] as const) {
    isoBox(ctx, x, y, 0.1, 0.1, height, shades);
  }
}

function deskTop(ctx: Ctx, x: number, y: number, w: number, palette: OfficePalette): void {
  const x0 = x + 0.04;
  const x1 = x + w - 0.04;
  legs(ctx, x0, y + 0.12, x1, y + 0.88, DESK_HEIGHT - 2, darken(palette.wood, 0.3));
  isoBox(ctx, x0, y + 0.12, x1 - x0, 0.76, 2, shadesOf(palette.wood), DESK_HEIGHT - 2);
}

/** A screen on a stand, facing the person at the front of the desk. */
function monitor(ctx: Ctx, x: number, y: number, w: number, palette: OfficePalette): void {
  const casing = shadesOf(darken(palette.metal, 0.45));
  isoBox(ctx, x + w / 2 - 0.06, y, 0.12, 0.08, 3, casing, DESK_HEIGHT);
  isoBox(ctx, x, y, w, 0.08, 10, casing, DESK_HEIGHT + 2);
  glowing(ctx, palette, () => {
    faceLeft(ctx, x + 0.06, x + w - 0.06, y + 0.08, DESK_HEIGHT + 3, DESK_HEIGHT + 11, palette.screen);
  });
  faceLeft(ctx, x + 0.1, x + w * 0.65, y + 0.08, DESK_HEIGHT + 8, DESK_HEIGHT + 9, lighten(palette.screen, 0.6));
  faceLeft(ctx, x + 0.1, x + w * 0.5, y + 0.08, DESK_HEIGHT + 5, DESK_HEIGHT + 6, darken(palette.screen, 0.35));
}

function keyboard(ctx: Ctx, x: number, y: number, palette: OfficePalette): void {
  isoBox(ctx, x, y, 0.45, 0.2, 1, shadesOf(lighten(palette.metal, 0.35)), DESK_HEIGHT);
  isoQuad(ctx, x + 0.05, y + 0.05, x + 0.4, y + 0.1, DESK_HEIGHT + 1, darken(palette.metal, 0.3));
}

/** A striped bar on two posts across the front of a desk that is not in use yet. */
function barrier(ctx: Ctx, x: number, y: number, palette: OfficePalette): void {
  const post = shadesOf(palette.face);
  isoBox(ctx, x, y, 0.1, 0.1, 11, post);
  isoBox(ctx, x + 0.9, y, 0.1, 0.1, 11, post);
  for (let i = 0; i < 6; i += 1) {
    const from = x + 0.05 + i * 0.15;
    faceLeft(ctx, from, from + 0.15, y + 0.08, 6, 11, i % 2 === 0 ? palette.neon : palette.face);
  }
}

function clipBox(ctx: Ctx, x: number, colour: string, palette: OfficePalette): void {
  isoBox(ctx, x, 1.28, 0.55, 0.44, 7, shadesOf(colour), 10);
  faceLeft(ctx, x, x + 0.55, 1.72, 12, 15, palette.face);
  for (let i = 0; i < 3; i += 1) faceLeft(ctx, x + 0.07 + i * 0.17, x + 0.15 + i * 0.17, 1.72, 13, 14, PAPER);
}

export function conveyor(ctx: Ctx, palette: OfficePalette): void {
  for (const x of [0.15, 1.35, 2.55, 3.75]) legs(ctx, x, 1.2, x + 0.1, 1.8, 6, darken(palette.metal, 0.35));
  isoBox(ctx, 0.05, 1.15, 3.9, 0.7, 4, shadesOf(palette.metal), 6);
  isoQuad(ctx, 0.12, 1.24, 3.88, 1.76, 10, darken(palette.metal, 0.55));
  for (let x = 0.3; x < 3.85; x += 0.3) isoQuad(ctx, x, 1.24, x + 0.08, 1.76, 10, lighten(palette.metal, 0.3));
  for (let x = 0.25; x < 3.9; x += 0.45) {
    const roller = isoPoint(x, 1.85, 8);
    disc(ctx, roller.x, roller.y, 1, palette.face);
  }
  clipBox(ctx, 0.5, palette.bots.loader, palette);
  clipBox(ctx, 2.3, palette.fabric, palette);
}

export function editingDesk(ctx: Ctx, palette: OfficePalette): void {
  deskTop(ctx, 5, 1, 1, palette);
  monitor(ctx, 5.04, 1.22, 0.45, palette);
  monitor(ctx, 5.53, 1.22, 0.45, palette);
  keyboard(ctx, 5.28, 1.55, palette);
  barrier(ctx, 5, 1.88, palette);
}

export function reviewDesk(ctx: Ctx, palette: OfficePalette): void {
  deskTop(ctx, 7, 1, 1, palette);
  monitor(ctx, 7.14, 1.22, 0.7, palette);
  keyboard(ctx, 7.25, 1.55, palette);
  barrier(ctx, 7, 1.88, palette);
}

export function studyDesk(ctx: Ctx, palette: OfficePalette): void {
  deskTop(ctx, 9, 1, 1, palette);
  isoBox(ctx, 9.45, 1.3, 0.4, 0.35, 2, shadesOf(palette.bots.editor), DESK_HEIGHT);
  isoBox(ctx, 9.47, 1.32, 0.36, 0.3, 2, shadesOf(palette.bots.seo), DESK_HEIGHT + 2);
  isoBox(ctx, 9.3, 1.65, 0.4, 0.2, 1, shadesOf(PAPER), DESK_HEIGHT);
  const base = isoPoint(9.2, 1.4, DESK_HEIGHT);
  rect(ctx, base.x - 2, base.y - 1, 5, 2, palette.face);
  line(ctx, base.x, base.y - 1, base.x - 2, base.y - 8, palette.face);
  line(ctx, base.x - 2, base.y - 8, base.x + 2, base.y - 12, palette.face);
  glowing(ctx, palette, () => {
    fillPoly(
      ctx,
      [
        { x: base.x + 1, y: base.y - 14 },
        { x: base.x + 5, y: base.y - 14 },
        { x: base.x + 8, y: base.y - 9 },
        { x: base.x - 1, y: base.y - 9 },
      ],
      palette.neon,
    );
  });
}

export function bookshelves(ctx: Ctx, palette: OfficePalette): void {
  isoBox(ctx, 10, 0.02, 2, 0.5, 28, shadesOf(palette.wood));
  const spines = [palette.bots.editor, palette.bots.scheduler, PAPER, palette.bots.seo, palette.bots.loader, palette.bots.rvs, palette.bots.posting, palette.bots.manager];
  for (let shelf = 0; shelf < 3; shelf += 1) {
    const low = 3 + shelf * 8;
    for (const bay of [10.08, 11.04]) {
      faceLeft(ctx, bay, bay + 0.88, 0.52, low, low + 7, darken(palette.wood, 0.55));
      for (let i = 0; i < 6; i += 1) {
        const colour = spines[(i + shelf * 3 + (bay > 11 ? 5 : 0)) % spines.length] ?? PAPER;
        const from = bay + 0.04 + i * 0.135;
        faceLeft(ctx, from, from + 0.11, 0.52, low, low + 4 + ((i + shelf) % 3), colour);
      }
    }
  }
}

export function schedulerDesk(ctx: Ctx, palette: OfficePalette): void {
  deskTop(ctx, 13, 1, 1, palette);
  monitor(ctx, 13.1, 1.22, 0.55, palette);
  keyboard(ctx, 13.2, 1.55, palette);
  isoBox(ctx, 13.72, 1.55, 0.16, 0.16, 4, shadesOf(palette.bots.scheduler), DESK_HEIGHT);
}

/** Hangs on the back wall behind the scheduler. */
export function wallCalendar(ctx: Ctx, palette: OfficePalette): void {
  faceLeft(ctx, 12.9, 14.7, 0, 11, 35, palette.face);
  faceLeft(ctx, 13, 14.6, 0, 12, 34, PAPER);
  faceLeft(ctx, 13, 14.6, 0, 29, 34, palette.bots.posting);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      const x = 13.08 + col * 0.3;
      const marked = (row === 0 && col === 3) || (row === 2 && col === 1);
      faceLeft(ctx, x, x + 0.22, 0, 14 + row * 5, 17 + row * 5, marked ? palette.bots.scheduler : darken(PAPER, 0.25));
    }
  }
}

export function commandDesk(ctx: Ctx, palette: OfficePalette): void {
  deskTop(ctx, 13, 5, 2, palette);
  monitor(ctx, 13.08, 5.2, 0.56, palette);
  monitor(ctx, 13.72, 5.2, 0.56, palette);
  monitor(ctx, 14.36, 5.2, 0.56, palette);
  keyboard(ctx, 13.3, 5.56, palette);
  keyboard(ctx, 14.15, 5.56, palette);
  isoBox(ctx, 13.9, 5.58, 0.15, 0.15, 4, shadesOf(palette.bots.manager), DESK_HEIGHT);
}

export function launchpad(ctx: Ctx, palette: OfficePalette): void {
  isoBox(ctx, 14.05, 9.05, 1.9, 1.9, 3, shadesOf(palette.metal));
  const centre = isoPoint(15, 10, 3);
  const { x, y } = centre;
  ellipse(ctx, x, y, 24, 12, darken(palette.metal, 0.45));
  ring(ctx, x, y, 21, 10, palette.neon);
  ring(ctx, x, y, 13, 6, lighten(palette.metal, 0.4));
  const body = lighten(palette.metal, 0.75);
  const red = palette.bots.posting;
  const fin = (side: 1 | -1, colour: string): void => {
    fillPoly(
      ctx,
      [
        { x: x + side * 5, y: y - 14 },
        { x: x + side * 12, y: y - 4 },
        { x: x + side * 12, y: y + 2 },
        { x: x + side * 5, y: y - 3 },
      ],
      colour,
    );
  };
  fin(-1, red);
  fin(1, darken(red, 0.2));
  rect(ctx, x - 3, y - 4, 7, 3, palette.face);
  rect(ctx, x - 6, y - 24, 8, 20, body);
  rect(ctx, x + 2, y - 24, 5, 20, darken(body, 0.2));
  rect(ctx, x - 6, y - 8, 13, 2, red);
  fillPoly(ctx, [{ x: x + 0.5, y: y - 37 }, { x: x + 7, y: y - 24 }, { x: x - 6, y: y - 24 }], red);
  disc(ctx, x, y - 17, 4, darken(palette.metal, 0.3));
  glowing(ctx, palette, () => {
    disc(ctx, x, y - 17, 2, palette.screen);
  });
  rect(ctx, x, y - 6, 1, 8, darken(red, 0.2));
}
