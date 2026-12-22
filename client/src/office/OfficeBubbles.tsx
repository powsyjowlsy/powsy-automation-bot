import type { BotId } from "@powsy/shared";
import { useLayoutEffect, type ReactElement } from "react";
import { CheckIcon, FailIcon, WarnIcon } from "../icons";
import type { Point } from "./geometry";
import type { Bubble } from "./types";

export interface ShownBubble {
  readonly id: BotId;
  readonly kind: Bubble["kind"];
  readonly text: string;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

const MARGIN = 4;
/** Space between two bubbles, enough for the upper one's tail. */
const STACK_GAP = 8;
/** How close the tail may come to a corner of the bubble. */
const TAIL_INSET = 12;

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high));

/**
 * Puts a bubble above `anchor`, moved as far as needed to stay inside the stage.
 * `tail` is measured from the bubble's left edge and keeps pointing at the anchor.
 */
export function clampBubble(anchor: Point, size: Size, stage: Size): { x: number; y: number; tail: number } {
  const x = clamp(anchor.x - size.width / 2, MARGIN, stage.width - MARGIN - size.width);
  const y = clamp(anchor.y - size.height, MARGIN, stage.height - MARGIN - size.height);
  return { x, y, tail: clamp(anchor.x - x, TAIL_INSET, size.width - TAIL_INSET) };
}

type Box = Point & Size;

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height + STACK_GAP && b.y < a.y + a.height + STACK_GAP;

/** The `y` that keeps a bubble off the ones already placed: above them, or below when there is no room. */
export function separateBubble(bubble: Box, placed: readonly Box[], stage: Size): number {
  const slide = (next: (hit: Box) => number): number => {
    let y = bubble.y;
    // Each step clears at least one placed bubble for good, so this many steps are enough.
    for (let step = 0; step <= placed.length; step += 1) {
      const hit = placed.find((other) => overlaps({ ...bubble, y }, other));
      if (hit === undefined) break;
      y = next(hit);
    }
    return y;
  };
  const above = slide((hit) => hit.y - STACK_GAP - bubble.height);
  if (above >= MARGIN) return above;
  const below = slide((hit) => hit.y + hit.height + STACK_GAP);
  return below + bubble.height <= stage.height - MARGIN ? below : bubble.y;
}

export interface PlacedBubble {
  readonly x: number;
  readonly y: number;
  readonly tail: number;
  /** How far down (or up, when negative) it was moved to get out of the way. */
  readonly shift: number;
}

export interface BubbleRequest {
  readonly anchor: Point;
  readonly size: Size;
  /** When a chat bubble ends; null for a bubble about work. */
  readonly untilMs: number | null;
  /** The shift it had last time, 0 for a new bubble. */
  readonly shift: number;
}

/**
 * Finds a place for every bubble. Bubbles about work come first, then the chat, oldest first, and
 * a chat bubble keeps the shift it has while that works, so nobody's words move as others talk.
 */
export function layoutBubbles<T extends BubbleRequest>(bubbles: readonly T[], stage: Size): Map<T, PlacedBubble> {
  const placed: Box[] = [];
  const out = new Map<T, PlacedBubble>();
  const order = [...bubbles].sort((a, b) => (a.untilMs ?? 0) - (b.untilMs ?? 0));
  for (const bubble of order) {
    const { x, y, tail } = clampBubble(bubble.anchor, bubble.size, stage);
    const kept: Box = { ...bubble.size, x, y: y + bubble.shift };
    const inside = kept.y >= MARGIN && kept.y + kept.height <= stage.height - MARGIN;
    const stays = bubble.untilMs !== null && inside && !placed.some((other) => overlaps(kept, other));
    const top = stays ? kept.y : separateBubble({ ...bubble.size, x, y }, placed, stage);
    placed.push({ ...bubble.size, x, y: top });
    out.set(bubble, { x, y: top, tail, shift: top - y });
  }
  return out;
}

const ICONS = {
  done: <CheckIcon className="icon icon-ok" />,
  warning: <WarnIcon className="icon icon-warn" />,
  error: <FailIcon className="icon icon-fail" />,
  say: null,
  think: null,
} as const;

/** The speech over the bots. `onShown` places the bubbles once they are in the page. */
export function OfficeBubbles({ bubbles, onShown }: { readonly bubbles: readonly ShownBubble[]; readonly onShown: () => void }): ReactElement {
  useLayoutEffect(() => {
    onShown();
  }, [bubbles, onShown]);

  return (
    <>
      {bubbles.map(({ id, kind, text }) => (
        <div key={`${id}:${kind}:${text}`} className="office-bubble" data-bot={id} data-kind={kind} aria-hidden="true">
          <span className="office-bubble-body">
            {ICONS[kind]}
            <span>{text}</span>
          </span>
        </div>
      ))}
    </>
  );
}
