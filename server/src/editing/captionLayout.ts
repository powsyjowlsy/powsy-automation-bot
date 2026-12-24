import type { CaptionFonts, LoadedFont } from "../fonts/store.js";

/*
 * Splits a caption into lines from the font's own widths, so that the preview and the
 * clip break in the same places and an animation can't move a word to another line.
 */

/** Neighbouring characters drawn in one font. */
export interface TextRun {
  readonly font: LoadedFont;
  readonly text: string;
}

export interface TextLine {
  readonly runs: readonly TextRun[];
  /** In pixels. */
  readonly width: number;
}

/** Width of a character that neither font has, as a part of the capital height. */
const UNKNOWN_WIDTH = 1.4;
/** Accents and joiners that sit on the letter before them. */
const NO_WIDTH = /^[\p{M}\p{Cf}]$/u;

interface Glyph {
  readonly font: LoadedFont;
  readonly width: number;
}

/** Both fonts are sized to the same capital height, so a borrowed character fits in. */
function glyph(character: string, fonts: CaptionFonts, capPx: number): Glyph | null {
  const codePoint = character.codePointAt(0) ?? 0;
  for (const font of [fonts.main, fonts.spare]) {
    const advance = font.metrics.advance(codePoint);
    if (advance !== null) return { font, width: (advance * capPx) / font.metrics.capHeight };
  }
  return null;
}

function measure(text: string, fonts: CaptionFonts, capPx: number): number {
  let width = 0;
  for (const character of text) width += glyph(character, fonts, capPx)?.width ?? (NO_WIDTH.test(character) ? 0 : UNKNOWN_WIDTH * capPx);
  return width;
}

function toRuns(text: string, fonts: CaptionFonts, capPx: number): TextRun[] {
  const runs: { font: LoadedFont; text: string }[] = [];
  for (const character of text) {
    const last = runs.at(-1);
    // A character that no font has stays with its neighbours.
    const font = glyph(character, fonts, capPx)?.font ?? last?.font ?? fonts.main;
    if (last?.font === font) last.text += character;
    else runs.push({ font, text: character });
  }
  return runs;
}

const segmenter = new Intl.Segmenter();

/** A word wider than a line is cut between letters. */
function cutWord(word: string, maxWidth: number, widthOf: (text: string) => number): string[] {
  if (widthOf(word) <= maxWidth) return [word];
  const pieces: string[] = [];
  let piece = "";
  for (const { segment } of segmenter.segment(word)) {
    if (piece !== "" && widthOf(piece + segment) > maxWidth) {
      pieces.push(piece);
      piece = "";
    }
    piece += segment;
  }
  return [...pieces, piece];
}

/** As few lines as possible, and among those the split with the most even widths. */
export function breakLines(text: string, maxWidth: number, widthOf: (text: string) => number): string[] {
  const words = text
    .split(/\s+/)
    .filter((w) => w !== "")
    .flatMap((w) => cutWord(w, maxWidth, widthOf));

  interface Split {
    readonly lines: readonly string[];
    readonly cost: number;
  }
  // best[n] is the best way to set the first n words.
  const best: Split[] = [{ lines: [], cost: 0 }];
  for (let end = 1; end <= words.length; end++) {
    let winner: Split | null = null;
    for (let start = end - 1; start >= 0; start--) {
      const line = words.slice(start, end).join(" ");
      const width = widthOf(line);
      // One word always fits: longer ones were cut.
      if (width > maxWidth && start < end - 1) break;
      const before = best[start];
      if (before === undefined) break;
      const split = { lines: [...before.lines, line], cost: before.cost + (1 - width / maxWidth) ** 2 };
      if (winner === null || split.lines.length < winner.lines.length || (split.lines.length === winner.lines.length && split.cost < winner.cost)) winner = split;
    }
    if (winner !== null) best.push(winner);
  }
  return [...(best.at(-1)?.lines ?? [])];
}

export interface CaptionLayout {
  readonly lines: readonly TextLine[];
  /** Capital height in pixels, after any shrinking. */
  readonly capPx: number;
}

const MAX_LINES = 4;
const SHRINK_STEPS = [1, 0.9, 0.8, 0.7, 0.6] as const;

/** A long caption is drawn smaller, down to 60%, until it takes no more than 4 lines. */
export function layoutCaption(text: string, fonts: CaptionFonts, wantedCapPx: number, maxWidth: number): CaptionLayout {
  let capPx = wantedCapPx;
  let lines: string[] = [];
  for (const step of SHRINK_STEPS) {
    capPx = wantedCapPx * step;
    lines = breakLines(text, maxWidth, (part) => measure(part, fonts, capPx));
    if (lines.length <= MAX_LINES) break;
  }
  return { capPx, lines: lines.map((line) => ({ runs: toRuns(line, fonts, capPx), width: measure(line, fonts, capPx) })) };
}
