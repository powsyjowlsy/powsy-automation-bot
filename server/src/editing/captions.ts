import type { KeepRange } from "@powsy/shared";
import { sourceToEditedMs, type Silence } from "./cuts.js";

/* Burned captions: tidy the timed lines and move them onto the edited clip. `ass.ts` draws them. */

/** A spoken line, timed on the source. */
export interface SpeechLine {
  readonly startSec: number;
  readonly endSec: number;
  readonly text: string;
}

/** A line to draw, timed on the edited clip. */
export interface CaptionLine {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

const MAX_LINES = 400;
const MAX_LINE_CHARS = 120;
const MIN_SHOWN_MS = 300;

function shorten(text: string): string {
  if (text.length <= MAX_LINE_CHARS) return text;
  // One character more shows whether the limit falls between two words.
  const space = text.slice(0, MAX_LINE_CHARS + 1).lastIndexOf(" ");
  return text.slice(0, space > 0 ? space : MAX_LINE_CHARS).trimEnd();
}

export function cleanLines(lines: readonly SpeechLine[], durationSec: number): SpeechLine[] {
  return lines
    .map((l) => ({ startSec: Math.max(0, l.startSec), endSec: Math.min(l.endSec, durationSec), text: l.text.trim() }))
    .filter((l) => l.text !== "" && l.endSec > l.startSec && l.startSec < durationSec)
    .sort((a, b) => a.startSec - b.startSec)
    .slice(0, MAX_LINES)
    .map((l) => ({ ...l, text: shorten(l.text) }));
}

/**
 * The engine's times are often a little early. A start inside a silence moves to where
 * the sound begins again, and an end inside one to where it stopped.
 */
export function snapLines(lines: readonly SpeechLine[], silences: readonly Silence[], durationSec: number): SpeechLine[] {
  const spans = silences.map((s) => ({ start: s.startSec, end: s.endSec ?? durationSec }));
  const around = (sec: number): { start: number; end: number } | undefined => spans.find((s) => sec > s.start && sec < s.end);
  return lines.map((line) => {
    const first = around(line.startSec);
    const last = around(line.endSec);
    if (first !== undefined && first === last) return line;
    return { ...line, startSec: first?.end ?? line.startSec, endSec: last?.start ?? line.endSec };
  });
}

export function mapLines(lines: readonly SpeechLine[], keeps: readonly KeepRange[], fps: number): CaptionLine[] {
  const shown = lines
    .map((l) => ({
      startMs: Math.round(sourceToEditedMs(keeps, fps, l.startSec * 1000)),
      endMs: Math.round(sourceToEditedMs(keeps, fps, l.endSec * 1000)),
      text: l.text,
    }))
    .filter((l) => l.endMs - l.startMs >= MIN_SHOWN_MS);
  return shown.map((l, i) => ({ ...l, endMs: Math.min(l.endMs, shown[i + 1]?.startMs ?? l.endMs) })).filter((l) => l.endMs > l.startMs);
}
