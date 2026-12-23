import type { EditorParams, KeepRange } from "@powsy/shared";
import { sourceToEditedMs, type Silence } from "./cuts.js";

/* Burned captions: tidy the timed lines, move them onto the edited clip, write the ASS file. */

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

type CaptionStyle = EditorParams["burnCaptions"]["stylePreset"];

/** Sizes are for a picture 1080 pixels on its short side. Box style draws its box in the outline colour. */
const STYLES: Readonly<Record<CaptionStyle, { size: number; border: 1 | 3; outline: number; colour: string; shadow: number }>> = {
  clean: { size: 72, border: 1, outline: 3, colour: "&H00000000", shadow: 1 },
  bold: { size: 88, border: 1, outline: 7, colour: "&H00000000", shadow: 0 },
  boxed: { size: 64, border: 3, outline: 14, colour: "&H60000000", shadow: 0 },
};

const WHITE = "&H00FFFFFF";

function assTime(ms: number): string {
  const total = Math.round(ms / 10);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${Math.floor(total / 360_000)}:${two(Math.floor(total / 6000) % 60)}:${two(Math.floor(total / 100) % 60)}.${two(total % 100)}`;
}

/** Braces and backslashes start ASS commands, and a line break would start a new event. */
function plainText(text: string): string {
  return text
    .replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, " ")
    .replaceAll("{", "(")
    .replaceAll("}", ")")
    .replaceAll("\\", "/");
}

export interface AssInput {
  readonly width: number;
  readonly height: number;
  readonly style: CaptionStyle;
  readonly lines: readonly CaptionLine[];
}

export function buildAss({ width, height, style, lines }: AssInput): string {
  const { size, border, outline, colour, shadow } = STYLES[style];
  const unit = Math.min(width, height) / 1080;
  const scaled = (value: number): number => Math.round(value * unit * 100) / 100;
  const side = Math.round(width * 0.083);
  // Tall clips keep the lower part free for the platforms' own buttons and text.
  const bottom = Math.round(height * (height > width ? 0.22 : 0.08));
  const fields = [
    "Default", "Arial", Math.round(size * unit), WHITE, WHITE, colour, colour,
    -1, 0, 0, 0, 100, 100, 0, 0,
    border, scaled(outline), scaled(shadow), 2, side, side, bottom, 1,
  ];
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: ${fields.join(",")}`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...lines.map((l) => `Dialogue: 0,${assTime(l.startMs)},${assTime(l.endMs)},Default,,0,0,0,,${plainText(l.text)}`),
    "",
  ].join("\n");
}
