// Ties the simulation and the renderer to the page: size, palette, the frame loop, and the
// positions of the HTML laid over the canvas.
import { BOT_IDS, type BotId } from "@powsy/shared";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useReducedMotion } from "../lib/reducedMotion";
import { botScreenPoint } from "./draw/bots";
import { createRenderer, type Renderer } from "./draw/scene";
import { createSim, stepSim } from "./director";
import { SCENE_HEIGHT, SCENE_WIDTH, sceneOffset, sceneScale, screenToCss, type Point } from "./geometry";
import { botPosition } from "./movement";
import { layoutBubbles, type ShownBubble } from "./OfficeBubbles";
import { usePalette } from "./palette";
import type { OfficeSim, SimInput } from "./types";
import { useFrameLoop } from "./useFrameLoop";

const SEED = Date.now();

/** The office as it was last seen, so coming back from the Canvas carries on from there. */
let left: OfficeSim | null = null;

/** Starts afresh; for tests. */
export function forgetOffice(): void {
  left = null;
}

/** Carries on only when nothing changed meanwhile: a change starts afresh rather than being acted out late. */
function openOffice(input: SimInput): OfficeSim {
  const same = left !== null && left.batchKey === input.batchKey && left.bots.every((b) => b.state === input.states[b.id]);
  return left !== null && same ? left : createSim(left?.rngState ?? SEED, input);
}
/** Scene pixels from the centre of a cube to its top. */
const CUBE_TOP = 11;
/** CSS pixels between the top of a cube and the bottom of its bubble. */
const BUBBLE_GAP = 18;

export type StageInput = Omit<SimInput, "nowMs" | "reducedMotion">;

interface Refs {
  readonly wrapRef: RefObject<HTMLDivElement | null>;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
}

/** Whole multiples of the scene when it fits, so there is no empty band around it. */
function stageWidth(available: number): number {
  return available >= SCENE_WIDTH ? SCENE_WIDTH * sceneScale(available) : available;
}

/** What is known about each bubble on the page: its size, and how far it was last moved aside. */
const known = new WeakMap<HTMLElement, { size: { width: number; height: number }; shift: number }>();

/** Moves the bubbles and bot buttons to where their bots are. */
function placeOverlays(stage: HTMLElement, sim: OfficeSim, width: number, tMs: number, reducedMotion: boolean): void {
  const scale = sceneScale(width);
  const offset = sceneOffset(width);
  const box = { width, height: (width * SCENE_HEIGHT) / SCENE_WIDTH };
  const points = new Map<BotId, Point>();
  const depths = new Map<BotId, number>();
  for (const bot of sim.bots) {
    points.set(bot.id, screenToCss(botScreenPoint(bot, tMs, reducedMotion), scale, offset));
    const tile = botPosition(bot);
    depths.set(bot.id, tile.x + tile.y);
  }
  // The same back-to-front order the bots are drawn in, so the one in front takes the click.
  const order = [...BOT_IDS].sort((a, b) => (depths.get(a) ?? 0) - (depths.get(b) ?? 0));

  for (const id of BOT_IDS) {
    const point = points.get(id);
    if (point === undefined) continue;
    const button = stage.querySelector<HTMLElement>(`.office-bot-button[data-bot="${id}"]`);
    if (button !== null) {
      button.style.transform = `translate(${point.x}px, ${point.y}px)`;
      button.style.setProperty("--depth", String(order.indexOf(id) + 1));
    }
  }

  const requests = [];
  for (const el of stage.querySelectorAll<HTMLElement>(".office-bubble")) {
    const bot = sim.bots.find((b) => b.id === el.dataset["bot"]);
    if (bot === undefined) continue;
    const seen = known.get(el) ?? { size: { width: el.offsetWidth, height: el.offsetHeight }, shift: 0 };
    // Held still while the bot bobs, so the words are easy to read and never flip between two places.
    const point = screenToCss(botScreenPoint(bot, tMs, true), scale, offset);
    requests.push({
      el,
      ...seen,
      anchor: { x: point.x, y: point.y - CUBE_TOP * scale - BUBBLE_GAP },
      untilMs: el.dataset["kind"] === "say" ? (bot.bubble?.untilMs ?? 0) : null,
    });
  }
  for (const [{ el, size }, at] of layoutBubbles(requests, box)) {
    known.set(el, { size, shift: at.shift });
    el.style.transform = `translate(${at.x}px, ${at.y}px)`;
    el.style.setProperty("--tail-x", `${at.tail}px`);
  }
}

function bubblesOf(sim: OfficeSim): ShownBubble[] {
  return sim.bots.flatMap(({ id, bubble }) => (bubble === null ? [] : [{ id, kind: bubble.kind, text: bubble.text }]));
}

/**
 * Runs the office on the canvas. Returns the bubbles to render and `place`, which puts
 * the overlays where the bots are without waiting for a frame.
 */
export function useOfficeStage({ wrapRef, stageRef, canvasRef }: Refs, input: StageInput, supported: boolean) {
  const reducedMotion = useReducedMotion();
  const palette = usePalette();
  const [size, setSize] = useState({ width: 0, dpr: 1 });
  const [bubbles, setBubbles] = useState<readonly ShownBubble[]>([]);

  const latest = useRef({ ...input, reducedMotion });
  const renderer = useRef<Renderer | null>(null);
  const sim = useRef<OfficeSim | null>(null);
  const width = useRef(0);
  const frames = useRef(0);
  const shownKey = useRef("");

  const place = useCallback(() => {
    const stage = stageRef.current;
    if (stage === null || sim.current === null) return;
    placeOverlays(stage, sim.current, width.current, Date.now(), latest.current.reducedMotion);
  }, [stageRef]);

  const paint = useCallback(
    (nowMs: number) => {
      const canvas = canvasRef.current;
      const stage = stageRef.current;
      if (canvas === null || stage === null || renderer.current === null || width.current <= 0) return;
      const now: SimInput = { ...latest.current, nowMs };
      const next = stepSim(sim.current ?? openOffice(now), now);
      sim.current = next;
      left = next;
      renderer.current.draw(next, nowMs, now.reducedMotion);
      placeOverlays(stage, next, width.current, nowMs, now.reducedMotion);
      frames.current += 1;
      canvas.dataset["frames"] = String(frames.current);
      const shown = bubblesOf(next);
      const key = shown.map((b) => `${b.id}:${b.kind}:${b.text}`).join("|");
      if (key !== shownKey.current) {
        shownKey.current = key;
        setBubbles(shown);
      }
    },
    [canvasRef, stageRef],
  );

  useLayoutEffect(() => {
    // Without motion nothing may walk off to meet a dragged file.
    latest.current = { ...input, dragActive: input.dragActive && !reducedMotion, reducedMotion };
  }, [input, reducedMotion]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!supported || canvas === null) return undefined;
    renderer.current = createRenderer(canvas);
    return () => {
      renderer.current = null;
    };
  }, [canvasRef, supported]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!supported || wrap === null) return undefined;
    const measure = (): void => {
      setSize((prev) => {
        const next = { width: stageWidth(wrap.clientWidth), dpr: window.devicePixelRatio || 1 };
        return prev.width === next.width && prev.dpr === next.dpr ? prev : next;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    // Zoom and moving to another screen change the pixel ratio but not always the width.
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [wrapRef, supported]);

  // With motion the loop picks up state changes. Without it, each change is drawn here.
  const still = reducedMotion ? `${BOT_IDS.map((id) => input.states[id]).join()};${input.batchKey ?? ""}` : "";

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (canvas === null || stage === null || renderer.current === null) return;
    width.current = size.width;
    for (const el of [stage, canvas]) {
      el.style.width = `${size.width}px`;
      el.style.height = `${(size.width * SCENE_HEIGHT) / SCENE_WIDTH}px`;
    }
    renderer.current.resize(size.width, size.dpr);
    renderer.current.setPalette(palette);
    // Resizing clears the canvas, so it is redrawn before the browser paints.
    paint(Date.now());
  }, [canvasRef, stageRef, size, palette, still, paint]);

  useFrameLoop(paint, supported && !reducedMotion);

  return { bubbles, place };
}
