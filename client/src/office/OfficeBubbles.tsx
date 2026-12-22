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
