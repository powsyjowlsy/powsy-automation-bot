import { BOT_IDS, type BotId, type BotState } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { createSim } from "../src/office/director";
import { botScreenPoint, drawBot } from "../src/office/draw/bots";
import { isoPoint } from "../src/office/draw/pixels";
import { createRenderer, type Renderer } from "../src/office/draw/scene";
import type { OfficePalette } from "../src/office/palette";
import type { OfficeBot, OfficeSim } from "../src/office/types";
import { FakeCanvas, type FakeContext } from "./fakeCanvas";

const BOT_COLOURS: Record<BotId, string> = {
  loader: "#eab308",
  editor: "#ec4899",
  rvs: "#8b5cf6",
  seo: "#22c55e",
  scheduler: "#3b82f6",
  manager: "#06b6d4",
  posting: "#f97316",
};

const LIGHT: OfficePalette = {
  floor: "#e9e4da",
  floorAlt: "#ded7ca",
  wall: "#c9d3e0",
  wallSide: "#b5c1d1",
  wood: "#b07a4f",
  metal: "#8a94a3",
  fabric: "#7c8db5",
  screen: "#4fd1c5",
  neon: "#f59e0b",
  glow: "transparent",
  shadow: "rgba(0, 0, 0, 0.18)",
  face: "#1f2937",
  ok: "#1d7a46",
  bots: BOT_COLOURS,
};
const DARK: OfficePalette = { ...LIGHT, glow: "#a78bfa" };

const STATES: Record<BotId, BotState> = {
  loader: "idle",
  editor: "idle",
  rvs: "idle",
  seo: "idle",
  scheduler: "idle",
  manager: "idle",
  posting: "idle",
};

function sim(states: Partial<Record<BotId, BotState>> = {}): OfficeSim {
  return createSim(1, {
    nowMs: 1000,
    states: { ...STATES, ...states },
    batchKey: null,
    batchCreatedMs: null,
    dragActive: false,
    reducedMotion: false,
  });
}

function botOf(world: OfficeSim, id: BotId): OfficeBot {
  const found = world.bots.find((b) => b.id === id);
  if (found === undefined) throw new Error(`no bot ${id}`);
  return found;
}

interface Setup {
  readonly renderer: Renderer;
  readonly screen: FakeCanvas;
  readonly cache: FakeContext;
  readonly frame: FakeContext;
}

function setup(palette: OfficePalette = LIGHT): Setup {
  const screen = new FakeCanvas();
  const made: FakeCanvas[] = [];
  const renderer = createRenderer(screen.asElement(), () => {
    const canvas = new FakeCanvas();
    made.push(canvas);
    return canvas.asElement();
  });
  const [cache, frame] = made;
  if (renderer === null || cache === undefined || frame === undefined) throw new Error("no renderer");
  renderer.resize(960, 1);
  renderer.setPalette(palette);
  return { renderer, screen, cache: cache.context, frame: frame.context };
}

/** How many times the cache was painted: each build starts by clearing it. */
const builds = (s: Setup): number => s.cache.clears;

describe("createRenderer", () => {
  it("returns null without a 2D context", () => {
    expect(createRenderer(new FakeCanvas(false).asElement(), () => new FakeCanvas().asElement())).toBeNull();
    expect(createRenderer(new FakeCanvas().asElement(), () => new FakeCanvas(false).asElement())).toBeNull();
  });

  it("builds the background once and again only for a new size, ratio or palette", () => {
    const s = setup();
    const world = sim();
    for (let i = 0; i < 5; i += 1) s.renderer.draw(world, i * 16, false);
    expect(builds(s)).toBe(1);

    s.renderer.resize(960, 1);
    s.renderer.setPalette(LIGHT);
    s.renderer.draw(world, 100, false);
    expect(builds(s)).toBe(1);

    s.renderer.resize(480, 1);
    s.renderer.draw(world, 116, false);
    s.renderer.resize(480, 2);
    s.renderer.draw(world, 132, false);
    s.renderer.setPalette(DARK);
    s.renderer.draw(world, 148, false);
    expect(builds(s)).toBe(4);
  });

  it("treats a ratio of 3 as 2 and sets the canvas size only when it changes", () => {
    const s = setup();
    s.renderer.resize(480, 3);
    expect([s.screen.width, s.screen.height]).toEqual([960, 600]);
    const sets = s.screen.sizeSets;
    s.renderer.draw(sim(), 0, false);
    s.renderer.resize(480, 2);
    s.renderer.draw(sim(), 16, false);
    expect(s.screen.sizeSets).toBe(sets);
    expect(builds(s)).toBe(1);
  });

  it("blits one whole-pixel rectangle with smoothing off", () => {
    const s = setup();
    s.renderer.resize(1000.5, 1.25);
    s.renderer.draw(sim(), 0, false);
    const blit = s.screen.context.images.at(-1);
    expect(blit?.args).toEqual([25, 16, 1200, 750]);
    expect(blit?.smoothing).toBe(false);
    expect(s.cache.imageSmoothingEnabled).toBe(false);
    expect(s.frame.images.every((image) => !image.smoothing)).toBe(true);
  });

  it("does nothing harmful at zero width", () => {
    const s = setup();
    s.renderer.resize(0, 2);
    expect(() => {
      s.renderer.draw(sim(), 0, false);
    }).not.toThrow();
    expect(s.screen.context.images).toHaveLength(0);
  });

  it("paints only whole pixels, never text", () => {
    for (const palette of [LIGHT, DARK]) {
      const s = setup(palette);
      s.renderer.draw(sim({ loader: "working", seo: "error", posting: "done" }), 733, false);
      const all = [...s.cache.fills, ...s.frame.fills];
      expect(all.length).toBeGreaterThan(500);
      expect(all.every((f) => [f.x, f.y, f.w, f.h].every(Number.isInteger))).toBe(true);
    }
  });

  it("glows only in the dark theme, and only while building the background", () => {
    const light = setup(LIGHT);
    light.renderer.draw(sim(), 0, false);
    expect(light.cache.fills.some((f) => f.blur > 0)).toBe(false);

    const dark = setup(DARK);
    dark.renderer.draw(sim(), 0, false);
    expect(dark.cache.fills.some((f) => f.blur === 8)).toBe(true);
    expect(dark.cache.shadowBlur).toBe(0);
    expect(dark.frame.fills.some((f) => f.blur > 0)).toBe(false);
  });

  it("closes the editor and review desks only", () => {
    const s = setup();
    s.renderer.draw(sim(), 0, false);
    const barrierOn = (deskX: number): boolean => {
      const from = isoPoint(deskX, 1.96, 8);
      for (let i = 0; i <= 16; i += 1) {
        const at = isoPoint(deskX + i / 16, 1.96, 8);
        if (s.cache.colourAt(Math.max(from.x, at.x), at.y) === LIGHT.neon) return true;
      }
      return false;
    };
    expect([5, 7].map(barrierOn)).toEqual([true, true]);
    expect([9, 13].map(barrierOn)).toEqual([false, false]);
  });

  it("draws bots back to front, ties in bot order", () => {
    const s = setup();
    const world = sim();
    const place = (id: BotId, x: number, y: number): OfficeBot => ({ ...botOf(world, id), tile: { x, y }, spot: null, mode: "desk" });
    const bots = [place("posting", 1, 1), place("seo", 3, 3), place("loader", 9, 9), place("editor", 2, 4)];
    s.renderer.draw({ ...world, bots }, 0, true);
    const firstPaint = (id: BotId): number => s.frame.fills.findIndex((f) => f.colour === BOT_COLOURS[id]);
    const order = bots.map((b) => b.id).sort((a, b) => firstPaint(a) - firstPaint(b));
    expect(order).toEqual(["posting", "editor", "seo", "loader"]);
  });

  it("flickers the arcade screen only while someone plays with motion on", () => {
    const flashes = (spot: string, reducedMotion: boolean): boolean => {
      const s = setup();
      const world = sim();
      const bot: OfficeBot = { ...botOf(world, "seo"), spot, mode: "lounge", tile: { x: 8, y: 10 } };
      s.renderer.draw({ ...world, bots: [bot] }, 320, reducedMotion);
      return s.frame.fills.some((f) => f.colour === LIGHT.neon);
    };
    expect(flashes("arcade-left", false)).toBe(true);
    expect(flashes("arcade-left", true)).toBe(false);
    expect(flashes("bar", false)).toBe(false);
  });
});

describe("bots", () => {
  const world = sim();
  const standing: OfficeBot = { ...botOf(world, "manager"), spot: null, mode: "desk", tile: { x: 6, y: 6 } };
  const ys = (bot: OfficeBot, reducedMotion: boolean): number[] =>
    [0, 300, 600, 900, 1200, 1500, 1800].map((t) => botScreenPoint(bot, t, reducedMotion).y);

  it("floats over the middle of its tile", () => {
    const centre = isoPoint(6.5, 6.5);
    expect(botScreenPoint(standing, 0, true)).toEqual({ x: centre.x, y: centre.y - 12 });
  });

  it("bobs unless sitting or with reduced motion", () => {
    expect(new Set(ys(standing, false)).size).toBeGreaterThan(2);
    expect(new Set(ys(standing, true)).size).toBe(1);
    const seated: OfficeBot = { ...standing, spot: "sofa-left", mode: "lounge", tile: { x: 2, y: 7 } };
    expect(new Set(ys(seated, false)).size).toBe(1);
    expect(ys(seated, false)[0]).toBe(isoPoint(2.5, 7.5).y - 12 + 3);
  });

  it("slumps 3 px on error", () => {
    const failed: OfficeBot = { ...standing, state: "error" };
    expect(botScreenPoint(failed, 500, false).y).toBe(botScreenPoint(standing, 500, false).y + 3);
  });

  it("is painted in its own colour around that point", () => {
    for (const id of BOT_IDS) {
      const canvas = new FakeCanvas();
      const bot: OfficeBot = { ...standing, id, doneDot: true };
      drawBot(canvas.getContext() as unknown as CanvasRenderingContext2D, bot, LIGHT, 0, true);
      const at = botScreenPoint(bot, 0, true);
      expect(canvas.context.colourAt(at.x + 4, at.y + 4)).toBeDefined();
      expect(canvas.context.colourAt(at.x - 2, at.y + 6)).toBe(BOT_COLOURS[id]);
      expect(canvas.context.colourAt(at.x, at.y - 22)).toBe(LIGHT.ok);
    }
  });
});
