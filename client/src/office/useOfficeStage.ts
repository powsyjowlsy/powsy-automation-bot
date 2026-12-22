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
import { clampBubble, separateBubble, type ShownBubble } from "./OfficeBubbles";
import { usePalette } from "./palette";
import type { OfficeSim, SimInput } from "./types";
import { useFrameLoop } from "./useFrameLoop";

const SEED = Date.now();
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

const bubbleSizes = new WeakMap<HTMLElement, { width: number; height: number }>();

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

  // Bubbles about work are placed first, so it is the chat that moves out of the way.
  const els = [...stage.querySelectorAll<HTMLElement>(".office-bubble")];
  const chatLast = [...els.filter((el) => el.dataset["kind"] !== "say"), ...els.filter((el) => el.dataset["kind"] === "say")];
  const placed: { x: number; y: number; width: number; height: number }[] = [];
  for (const bubble of chatLast) {
    const point = points.get(bubble.dataset["bot"] as BotId);
    if (point === undefined) continue;
    let size = bubbleSizes.get(bubble);
    if (size === undefined) {
      size = { width: bubble.offsetWidth, height: bubble.offsetHeight };
      bubbleSizes.set(bubble, size);
    }
    const at = clampBubble({ x: point.x, y: point.y - CUBE_TOP * scale - BUBBLE_GAP }, size, box);
    const y = separateBubble({ x: at.x, y: at.y, ...size }, placed, box);
    placed.push({ x: at.x, y, ...size });
    bubble.style.transform = `translate(${at.x}px, ${y}px)`;
    bubble.style.setProperty("--tail-x", `${at.tail}px`);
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
      const next = stepSim(sim.current ?? createSim(SEED, now), now);
      sim.current = next;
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
