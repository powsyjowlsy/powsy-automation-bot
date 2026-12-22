// Puts a frame together: cached furniture, then the bots, at 480 x 300, scaled up in one blit.
import { BOT_IDS } from "@powsy/shared";
import { backingSize, SCENE_HEIGHT, SCENE_WIDTH, sceneOffset, sceneScale } from "../geometry";
import { botPosition } from "../movement";
import { lighten, type OfficePalette } from "../palette";
import type { OfficeBot, OfficeSim } from "../types";
import { drawBackground } from "./background";
import { drawBot, restingSpot } from "./bots";
import { arcadeScreen } from "./lounge";
import type { Ctx } from "./pixels";

const FLICKER_MS = 160;

export interface Renderer {
  resize(cssWidth: number, dpr: number): void;
  setPalette(palette: OfficePalette): void;
  draw(sim: OfficeSim, tMs: number, reducedMotion: boolean): void;
}

function depth(bot: OfficeBot): number {
  const { x, y } = botPosition(bot);
  return x + y;
}

function backToFront(bots: readonly OfficeBot[]): OfficeBot[] {
  return [...bots].sort((a, b) => depth(a) - depth(b) || BOT_IDS.indexOf(a.id) - BOT_IDS.indexOf(b.id));
}

function flicker(ctx: Ctx, bots: readonly OfficeBot[], palette: OfficePalette, tMs: number): void {
  const colours = [palette.screen, lighten(palette.screen, 0.45), palette.neon];
  for (const bot of bots) {
    const spot = restingSpot(bot)?.id;
    if (spot !== "arcade-left" && spot !== "arcade-right") continue;
    const step = Math.floor(tMs / FLICKER_MS);
    arcadeScreen(ctx, spot === "arcade-left" ? 0 : 1, colours[step % colours.length] ?? palette.screen, step % 2 === 0 ? palette.face : "#ffffff");
  }
}

function sceneCanvas(makeCanvas: () => HTMLCanvasElement): { canvas: HTMLCanvasElement; ctx: Ctx } | null {
  const canvas = makeCanvas();
  canvas.width = SCENE_WIDTH;
  canvas.height = SCENE_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  ctx.imageSmoothingEnabled = false;
  return { canvas, ctx };
}

/** Null when the browser has no 2D context to give. */
export function createRenderer(
  canvas: HTMLCanvasElement,
  makeCanvas: () => HTMLCanvasElement = () => document.createElement("canvas"),
): Renderer | null {
  const screen = canvas.getContext("2d");
  if (screen === null) return null;
  const cache = sceneCanvas(makeCanvas);
  const frame = sceneCanvas(makeCanvas);
  if (cache === null || frame === null) return null;

  let width = 0;
  let ratio = 1;
  let palette: OfficePalette | null = null;
  let stale = true;

  return {
    resize(cssWidth, dpr) {
      const nextWidth = Math.max(0, cssWidth);
      const nextRatio = Math.min(2, dpr > 0 ? dpr : 1);
      if (nextWidth !== width || nextRatio !== ratio) stale = true;
      width = nextWidth;
      ratio = nextRatio;
      const size = backingSize(width, ratio);
      if (canvas.width !== size.width) canvas.width = size.width;
      if (canvas.height !== size.height) canvas.height = size.height;
    },
    setPalette(next) {
      if (next !== palette) stale = true;
      palette = next;
    },
    draw(sim, tMs, reducedMotion) {
      if (palette === null || width <= 0) return;
      if (stale) {
        drawBackground(cache.ctx, palette);
        stale = false;
      }
      frame.ctx.clearRect(0, 0, SCENE_WIDTH, SCENE_HEIGHT);
      frame.ctx.drawImage(cache.canvas, 0, 0);
      if (!reducedMotion) flicker(frame.ctx, sim.bots, palette, tMs);
      for (const bot of backToFront(sim.bots)) drawBot(frame.ctx, bot, palette, tMs, reducedMotion);

      const scale = sceneScale(width);
      const offset = sceneOffset(width);
      screen.clearRect(0, 0, canvas.width, canvas.height);
      // Resizing a canvas turns smoothing back on.
      screen.imageSmoothingEnabled = false;
      screen.drawImage(
        frame.canvas,
        Math.round(offset.x * ratio),
        Math.round(offset.y * ratio),
        Math.round(SCENE_WIDTH * scale * ratio),
        Math.round(SCENE_HEIGHT * scale * ratio),
      );
    },
  };
}
