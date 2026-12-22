// The lounge: sofa, beanbags, mini bar, pool table, arcade cabinets and a plant.
import { darken, lighten, shadesOf, type OfficePalette } from "../palette";
import { glowing, PAPER } from "./furniture";
import { disc, ellipse, faceLeft, isoBox, isoPoint, isoQuad, line, rect, type Ctx } from "./pixels";

export function sofa(ctx: Ctx, palette: OfficePalette): void {
  const frame = shadesOf(palette.fabric);
  isoBox(ctx, 2.02, 6.04, 1.96, 0.3, 17, shadesOf(darken(palette.fabric, 0.12)));
  isoBox(ctx, 2.02, 6.34, 0.22, 0.6, 11, frame);
  isoBox(ctx, 2.24, 6.34, 1.52, 0.6, 6, shadesOf(darken(palette.fabric, 0.2)));
  for (const x of [2.25, 3.01]) {
    isoBox(ctx, x, 6.34, 0.74, 0.58, 2, shadesOf(lighten(palette.fabric, 0.15)), 6);
    faceLeft(ctx, x + 0.08, x + 0.66, 6.34, 10, 15, lighten(palette.fabric, 0.15));
  }
  isoBox(ctx, 3.76, 6.34, 0.22, 0.6, 11, frame);
}

export function beanbag(ctx: Ctx, tileX: number, tileY: number, colour: string): void {
  const { x, y } = isoPoint(tileX + 0.5, tileY + 0.5);
  ellipse(ctx, x, y - 1, 13, 6, darken(colour, 0.3));
  ellipse(ctx, x, y - 4, 12, 6, colour);
  ellipse(ctx, x - 1, y - 8, 8, 5, colour);
  ellipse(ctx, x - 1, y - 9, 5, 2, darken(colour, 0.2));
  ellipse(ctx, x - 5, y - 6, 2, 1, lighten(colour, 0.3));
  line(ctx, x - 1, y - 7, x + 3, y - 1, darken(colour, 0.2));
}

/** A dark board with a cup outlined in light tubing, on two posts behind the counter. */
function barSign(ctx: Ctx, palette: OfficePalette): void {
  isoBox(ctx, 9.45, 6.12, 0.08, 0.08, 17, shadesOf(palette.metal));
  isoBox(ctx, 10.47, 6.12, 0.08, 0.08, 17, shadesOf(palette.metal));
  faceLeft(ctx, 9.35, 10.65, 6.2, 16, 32, palette.face);
  const { x, y } = isoPoint(10, 6.2, 23);
  glowing(ctx, palette, () => {
    const tube = palette.neon;
    line(ctx, x - 5, y - 3, x + 3, y + 1, tube);
    line(ctx, x - 5, y - 3, x - 4, y + 2, tube);
    line(ctx, x + 3, y + 1, x + 2, y + 5, tube);
    line(ctx, x - 4, y + 2, x + 2, y + 5, tube);
    line(ctx, x + 4, y + 2, x + 6, y + 4, tube);
    line(ctx, x + 6, y + 4, x + 3, y + 4, tube);
    line(ctx, x - 2, y - 4, x - 2, y - 6, tube);
    line(ctx, x + 1, y - 3, x + 1, y - 5, tube);
  });
}

export function miniBar(ctx: Ctx, palette: OfficePalette): void {
  barSign(ctx, palette);
  isoBox(ctx, 9.05, 6.3, 1.9, 0.5, 11, shadesOf(palette.wood));
  for (let x = 9.15; x < 10.9; x += 0.36) faceLeft(ctx, x, x + 0.24, 6.8, 2, 9, darken(palette.wood, 0.2));
  isoBox(ctx, 9, 6.26, 2, 0.62, 2, shadesOf(lighten(palette.wood, 0.3)), 11);
  const bottles = [palette.ok, palette.bots.posting, palette.bots.manager];
  bottles.forEach((colour, i) => {
    const { x, y } = isoPoint(9.22 + i * 0.3, 6.55, 13);
    rect(ctx, x - 1, y - 6, 3, 6, colour);
    rect(ctx, x, y - 9, 1, 3, colour);
    rect(ctx, x - 1, y - 4, 3, 2, PAPER);
  });
  const cup = isoPoint(10.6, 6.6, 13);
  rect(ctx, cup.x - 2, cup.y - 4, 4, 4, PAPER);
  rect(ctx, cup.x + 2, cup.y - 3, 1, 2, PAPER);
}

export function poolTable(ctx: Ctx, palette: OfficePalette): void {
  const leg = shadesOf(darken(palette.wood, 0.35));
  for (const [x, y] of [[5.2, 8.2], [6.6, 8.2], [5.2, 9.6], [6.6, 9.6]] as const) isoBox(ctx, x, y, 0.2, 0.2, 5, leg);
  isoBox(ctx, 5.08, 8.08, 1.84, 1.84, 6, shadesOf(palette.wood), 5);
  const felt = darken(palette.ok, 0.1);
  isoQuad(ctx, 5.22, 8.22, 6.78, 9.78, 11, darken(felt, 0.3));
  isoQuad(ctx, 5.3, 8.3, 6.78, 9.78, 11, felt);
  for (const [x, y] of [[5.24, 8.24], [6, 8.22], [6.76, 8.24], [5.24, 9.76], [6, 9.78], [6.76, 9.76]] as const) {
    const pocket = isoPoint(x, y, 11);
    ellipse(ctx, pocket.x, pocket.y, 2, 1, palette.face);
  }
  const balls = [
    [5.7, 8.7, PAPER],
    [6.25, 9.15, palette.bots.loader],
    [6.45, 9.1, palette.bots.editor],
    [6.4, 9.38, palette.bots.scheduler],
    [6.2, 9.42, palette.face],
    [6.05, 8.65, palette.bots.posting],
  ] as const;
  for (const [x, y, colour] of balls) {
    const ball = isoPoint(x, y, 11);
    rect(ctx, ball.x - 1, ball.y - 2, 3, 2, colour);
    rect(ctx, ball.x, ball.y - 3, 1, 4, colour);
  }
}

const CABINET_X = [8.14, 9.14] as const;

/** The lit screen of one cabinet; drawn again over the cache while someone plays. */
export function arcadeScreen(ctx: Ctx, index: 0 | 1, colour: string, dot: string): void {
  const x = CABINET_X[index];
  faceLeft(ctx, x + 0.1, x + 0.62, 11.9, 11, 18, colour);
  faceLeft(ctx, x + 0.2, x + 0.34, 11.9, 13, 15, dot);
  faceLeft(ctx, x + 0.42, x + 0.52, 11.9, 15, 17, dot);
}

export function arcade(ctx: Ctx, palette: OfficePalette): void {
  CABINET_X.forEach((x, i) => {
    const index = i === 0 ? 0 : 1;
    const colour = index === 0 ? palette.bots.rvs : palette.bots.manager;
    isoBox(ctx, x, 11.3, 0.72, 0.6, 23, shadesOf(darken(colour, 0.25)));
    faceLeft(ctx, x + 0.05, x + 0.67, 11.9, 10, 19, palette.face);
    glowing(ctx, palette, () => {
      arcadeScreen(ctx, index, palette.screen, palette.face);
      faceLeft(ctx, x + 0.06, x + 0.66, 11.9, 20, 23, palette.neon);
    });
    isoBox(ctx, x, 11.9, 0.72, 0.1, 2, shadesOf(lighten(colour, 0.1)), 7);
    const stick = isoPoint(x + 0.2, 11.95, 9);
    rect(ctx, stick.x, stick.y - 3, 1, 3, PAPER);
    rect(ctx, stick.x - 1, stick.y - 4, 3, 2, palette.bots.posting);
    for (const [at, button] of [[0.44, palette.bots.loader], [0.58, palette.bots.seo]] as const) {
      const spot = isoPoint(x + at, 11.95, 9);
      rect(ctx, spot.x, spot.y - 1, 2, 2, button);
    }
    faceLeft(ctx, x + 0.26, x + 0.46, 11.9, 1, 5, palette.face);
  });
}

export function plant(ctx: Ctx, palette: OfficePalette): void {
  isoBox(ctx, 0.3, 11.3, 0.45, 0.45, 8, shadesOf(palette.bots.posting));
  const { x, y } = isoPoint(0.52, 11.52, 8);
  const leaf = darken(palette.ok, 0.1);
  disc(ctx, x - 5, y - 6, 4, darken(leaf, 0.2));
  disc(ctx, x + 5, y - 7, 4, leaf);
  disc(ctx, x, y - 12, 5, lighten(leaf, 0.12));
  disc(ctx, x, y - 4, 4, leaf);
  line(ctx, x, y - 2, x, y - 12, darken(leaf, 0.35));
  line(ctx, x - 1, y - 2, x - 5, y - 6, darken(leaf, 0.35));
}
