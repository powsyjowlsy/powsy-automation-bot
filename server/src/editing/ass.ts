import type { CaptionAnimation, CaptionSize, CaptionStyle, EditorParams } from "@powsy/shared";
import type { CaptionFonts, LoadedFont } from "../fonts/store.js";
import { layoutCaption, type TextLine } from "./captionLayout.js";
import type { CaptionLine } from "./captions.js";

/*
 * Writes the ASS file that FFmpeg draws the captions from. Every line of text is placed
 * by itself and drawn twice: first what lies behind it (outline, shadow or box), then the
 * letters. So nothing behind one line can cover the letters of another.
 */

/** Colours are written as ASS wants them: blue, green, red. */
interface Look {
  /** Capital height for a picture 1080 pixels on its short side, at medium size. */
  readonly cap: number;
  readonly text: string;
  readonly behind:
    | { readonly kind: "outline"; readonly width: number; readonly shadow: number }
    /** `alpha` goes from 00 (solid) to FF (invisible). */
    | { readonly kind: "box"; readonly colour: string; readonly alpha: string }
    | { readonly kind: "glow"; readonly width: number; readonly blur: number; readonly alpha: string };
}

const BLACK = "000000";
const WHITE = "FFFFFF";

const LOOKS: Readonly<Record<CaptionStyle, Look>> = {
  clean: { cap: 46, text: WHITE, behind: { kind: "outline", width: 3, shadow: 1 } },
  bold: { cap: 56, text: WHITE, behind: { kind: "outline", width: 7, shadow: 0 } },
  boxed: { cap: 41, text: WHITE, behind: { kind: "box", colour: BLACK, alpha: "60" } },
  yellow: { cap: 52, text: "1FDCFF", behind: { kind: "outline", width: 6, shadow: 0 } },
  card: { cap: 41, text: "1A1414", behind: { kind: "box", colour: WHITE, alpha: "00" } },
  soft: { cap: 46, text: WHITE, behind: { kind: "glow", width: 4, blur: 7, alpha: "40" } },
};

const SIZES: Readonly<Record<CaptionSize, number>> = { small: 0.8, medium: 1, large: 1.25 };

/* Lengths below are parts of the capital height. */
/** From one baseline to the next. */
const LINE_STEP = 1.7;
/** How far letters like g and y reach under the baseline. */
const BELOW_BASELINE = 0.3;
const BOX_PADDING_X = 0.75;
const BOX_PADDING_Y = 0.7;
const BOX_CORNER = 0.45;
const SLIDE_FROM = 0.9;

/** Pairs of letters are sometimes set wider apart than their widths say. */
const SPARE_WIDTH = 0.97;
const POP_FROM = 0.8;

/** How long an animation takes, and the most of a line's time it may use. */
const ANIMATION_MS: Readonly<Record<Exclude<CaptionAnimation, "none">, number>> = { fade: 180, pop: 140, slide: 200 };
const MAX_ANIMATION_SHARE = 0.25;

function assTime(ms: number): string {
  const total = Math.round(ms / 10);
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${Math.floor(total / 360_000)}:${two(Math.floor(total / 6000) % 60)}:${two(Math.floor(total / 100) % 60)}.${two(total % 100)}`;
}

/** Braces and backslashes start ASS commands, and a line break would start a new event. */
function plainText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, " ")
    .replaceAll("{", "(")
    .replaceAll("}", ")")
    .replaceAll("\\", "/");
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** FFmpeg's text renderer takes a font size to mean ascent plus descent, not the em. */
function fontSize({ metrics }: LoadedFont, capPx: number): number {
  return round((capPx / metrics.capHeight) * (metrics.ascent + metrics.descent));
}

const fontTags = (font: LoadedFont, capPx: number): string => `\\fn${font.entry.family}\\b${font.entry.bold ? 1 : 0}\\fs${fontSize(font, capPx)}`;

function lineText(line: TextLine, capPx: number): string {
  return line.runs.map((run) => `{${fontTags(run.font, capPx)}}${run.text}`).join("");
}

/** The middle of the line's own box, for a baseline at `baseline`. */
function lineMiddle(line: TextLine, baseline: number, capPx: number): number {
  const reach = (part: "ascent" | "descent"): number => Math.max(...line.runs.map(({ font: { metrics } }) => (metrics[part] / metrics.capHeight) * capPx));
  return baseline + (reach("descent") - reach("ascent")) / 2;
}

/** A box with round corners, as an ASS drawing. */
function roundedBox(width: number, height: number, corner: number): string {
  const [w, h] = [Math.round(width), Math.round(height)];
  const r = Math.min(Math.round(corner), Math.floor(Math.min(w, h) / 2));
  const k = Math.round(r * 0.45);
  return [
    `m ${r} 0 l ${w - r} 0 b ${w - k} 0 ${w} ${k} ${w} ${r}`,
    `l ${w} ${h - r} b ${w} ${h - k} ${w - k} ${h} ${w - r} ${h}`,
    `l ${r} ${h} b ${k} ${h} 0 ${h - k} 0 ${h - r}`,
    `l 0 ${r} b 0 ${k} ${k} 0 ${r} 0`,
  ].join(" ");
}

/** Places something with its middle at x, y, and moves it there. `centre` is the middle of the whole caption. */
function placeTags(animation: CaptionAnimation, lengthMs: number, x: number, y: number, centre: number, capPx: number): string {
  const still = `\\an5\\pos(${round(x)},${round(y)})`;
  if (animation === "none") return still;
  const ms = Math.round(Math.min(ANIMATION_MS[animation], lengthMs * MAX_ANIMATION_SHARE));
  if (animation === "fade") return `${still}\\fad(${ms},${ms})`;
  const from = animation === "pop" ? centre + (y - centre) * POP_FROM : y + SLIDE_FROM * capPx;
  // A pop is solid halfway, so that its growth is seen.
  const move = `\\an5\\move(${round(x)},${round(from)},${round(x)},${round(y)},0,${ms})\\fad(${animation === "pop" ? Math.round(ms / 2) : ms},0)`;
  if (animation === "slide") return move;
  const percent = POP_FROM * 100;
  return `${move}\\fscx${percent}\\fscy${percent}\\t(0,${ms},\\fscx100\\fscy100)`;
}

export type CaptionLook = Pick<EditorParams["burnCaptions"], "stylePreset" | "size" | "position" | "animation">;

export interface AssInput {
  readonly width: number;
  readonly height: number;
  readonly look: CaptionLook;
  readonly fonts: CaptionFonts;
  readonly lines: readonly CaptionLine[];
}

export function buildAss({ width, height, look, fonts, lines }: AssInput): string {
  const { cap, text: textColour, behind } = LOOKS[look.stylePreset];
  const unit = Math.min(width, height) / 1080;
  const wantedCap = cap * SIZES[look.size] * unit;
  const side = Math.round(width * 0.083);
  // Tall clips keep the lower part free for the platforms' own buttons and text.
  const lowest = height - Math.round(height * (height > width ? 0.22 : 0.08));
  const middleX = width / 2;

  const drawCaption = (caption: CaptionLine): string[] => {
    const text = plainText(caption.text);
    const boxed = behind.kind === "box";
    const room = (width - 2 * side - (boxed ? 2 * BOX_PADDING_X * wantedCap : 0)) * SPARE_WIDTH;
    const { lines: rows, capPx } = layoutCaption(text, fonts, wantedCap, room);
    if (rows.length === 0) return [];
    const paddingY = BOX_PADDING_Y * capPx;
    // From the top of the capitals in the first line to the baseline of the last.
    const inkHeight = capPx * (1 + LINE_STEP * (rows.length - 1));
    const bottom = look.position === "middle" ? (height + inkHeight) / 2 : lowest - (boxed ? paddingY : BELOW_BASELINE * capPx);
    const centre = bottom - inkHeight / 2;

    const event = (layer: 0 | 1, y: number, tags: string, content: string): string => {
      const place = placeTags(look.animation, caption.endMs - caption.startMs, middleX, y, centre, capPx);
      return `Dialogue: ${layer},${assTime(caption.startMs)},${assTime(caption.endMs)},Default,,0,0,0,,{${place}${tags}}${content}`;
    };
    const placed = rows.map((row, i) => ({ content: lineText(row, capPx), y: lineMiddle(row, bottom - capPx * LINE_STEP * (rows.length - 1 - i), capPx) }));
    const letters = placed.map(({ content, y }) => event(1, y, "", content));

    if (behind.kind === "box") {
      const boxWidth = Math.max(...rows.map((r) => r.width)) + 2 * BOX_PADDING_X * capPx;
      const box = roundedBox(boxWidth, inkHeight + 2 * paddingY, BOX_CORNER * capPx);
      return [event(0, centre, `\\1c&H${behind.colour}&\\1a&H${behind.alpha}&\\p1`, box), ...letters];
    }
    const outline = `\\1c&H${BLACK}&\\3c&H${BLACK}&\\bord${round(behind.width * unit)}`;
    const effect =
      behind.kind === "outline" ? `\\4c&H${BLACK}&\\shad${round(behind.shadow * unit)}` : `\\1a&H${behind.alpha}&\\3a&H${behind.alpha}&\\blur${round(behind.blur * unit)}`;
    return [...placed.map(({ content, y }) => event(0, y, outline + effect, content)), ...letters];
  };

  const { main } = fonts;
  const colour = `&H00${textColour}`;
  const fields = [
    "Default", main.entry.family, fontSize(main, wantedCap), colour, colour, `&H00${BLACK}`, `&H00${BLACK}`,
    main.entry.bold ? -1 : 0, 0, 0, 0, 100, 100, 0, 0,
    1, 0, 0, 5, 0, 0, 0, 1,
  ];
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    // Without these the small preview gets the blur of a full-size clip.
    `LayoutResX: ${width}`,
    `LayoutResY: ${height}`,
    // Lines are only broken where this file breaks them.
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: ${fields.join(",")}`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...lines.flatMap(drawCaption),
    "",
  ].join("\n");
}
