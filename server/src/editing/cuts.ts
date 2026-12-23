import type { EditPlan, EditTrim, KeepRange } from "@powsy/shared";
import { z } from "zod";

/*
 * Which parts of a clip are kept. Frames are counted on the output's frame grid in the
 * source, so picture and sound are cut at exactly the same places. Pure functions only.
 */

export interface Silence {
  readonly startSec: number;
  /** Null: it runs to the end of the sound. */
  readonly endSec: number | null;
}

export const QUIET_NOTE = "Most of this clip is quiet, so nothing was cut.";

const PADDING_SEC = { normal: 0.1, softer: 0.25 } as const;
const MIN_CUT_FRAMES = 6;
const MIN_PIECE_SEC = 0.3;
const MAX_CUTS = 60;
const MIN_KEPT_SEC = 1;
/** Keeps a time that is exactly on a frame from being rounded to its neighbour. */
const EPSILON = 1e-6;

const SilenceMark = z.object({ kind: z.enum(["start", "end"]), sec: z.coerce.number() });

/** Reads what FFmpeg's silencedetect filter printed. */
export function parseSilences(stderr: string): Silence[] {
  const silences: Silence[] = [];
  let open: number | null = null;
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g)) {
    const mark = SilenceMark.parse({ kind: match[1], sec: match[2] });
    const sec = Math.max(0, mark.sec);
    if (mark.kind === "start") open = sec;
    else if (open !== null) {
      silences.push({ startSec: open, endSec: sec });
      open = null;
    }
  }
  if (open !== null) silences.push({ startSec: open, endSec: null });
  return silences;
}

export function frameCount(durationMs: number, fps: number): number {
  return Math.floor((durationMs / 1000) * fps + 0.001);
}

/** The first frame that is kept when a clip starts later. */
function startFrame(startAtMs: number, fps: number): number {
  return Math.floor((startAtMs / 1000) * fps + EPSILON);
}

export interface CutInput {
  /** Where the picture ends, and the edit with it. */
  readonly durationMs: number;
  /** Where the sound ends; the rest of the picture is kept over silence. Null without sound. */
  readonly soundMs: number | null;
  readonly fps: number;
  readonly silences: readonly Silence[];
  readonly trim: EditTrim;
  readonly minDurationSec: number;
  /** Skipped from the start of the source. */
  readonly startAtMs: number;
}

export interface CutPlan {
  readonly keeps: KeepRange[];
  /** Removed stretches, a skipped start included. */
  readonly cutCount: number;
  readonly cutMs: number;
  readonly note: string | null;
}

const size = (range: KeepRange): number => range.to - range.from;

/** The stretches of 0..total that the given ordered ranges leave out. */
function gaps(ranges: readonly KeepRange[], total: number): KeepRange[] {
  const out: KeepRange[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.from > at) out.push({ from: at, to: range.from });
    at = range.to;
  }
  if (total > at) out.push({ from: at, to: total });
  return out;
}

function mergeSilences(silences: readonly Silence[], endSec: number): { start: number; end: number }[] {
  const sorted = silences
    .map((s) => ({ start: Math.max(0, s.startSec), end: Math.min(endSec, s.endSec ?? endSec) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const s of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else merged.push(s);
  }
  return merged;
}

/** Where two cuts leave too little between them, the shorter cut is given up. */
function dropCrowdedCuts(cuts: KeepRange[], fps: number): void {
  let i = 1;
  while (i < cuts.length) {
    const before = cuts[i - 1];
    const after = cuts[i];
    if (before === undefined || after === undefined || after.from - before.to >= MIN_PIECE_SEC * fps - EPSILON) {
      i++;
      continue;
    }
    cuts.splice(size(before) < size(after) ? i - 1 : i, 1);
    // The cut before this one now has a new neighbour, which can only be further away.
    i = Math.max(1, i - 1);
  }
}

/** The first frame that starts after the sound has ended, or the edit's end when the sound lasts that long. */
function soundFrames({ durationMs, soundMs, fps }: CutInput, total: number): number {
  return Math.min(total, Math.ceil((Math.min(durationMs, soundMs ?? durationMs) / 1000) * fps - EPSILON));
}

function silenceCuts(input: CutInput, total: number): KeepRange[] {
  const { fps, trim } = input;
  if (trim === "off") return [];
  const endSec = Math.min(input.durationMs, input.soundMs ?? input.durationMs) / 1000;
  // Picture that is left after the sound is never cut, and stays long enough not to be a flash.
  const heardFrames = soundFrames(input, total);
  const lastCut = heardFrames === total ? total : Math.min(heardFrames, total - Math.ceil(MIN_PIECE_SEC * fps - EPSILON));
  const shortest = trim === "softer" ? 2 * input.minDurationSec : input.minDurationSec;
  const pad = PADDING_SEC[trim];
  const oneFrame = 1 / fps;

  let cuts: KeepRange[] = [];
  for (const s of mergeSilences(input.silences, endSec)) {
    if (s.end - s.start < shortest - EPSILON) continue;
    // Against the very start or end of the sound there is no speech to leave room for.
    const from = s.start < oneFrame ? 0 : Math.ceil((s.start + pad) * fps - EPSILON);
    const to = s.end > endSec - oneFrame ? lastCut : Math.min(lastCut, Math.floor((s.end - pad) * fps + EPSILON));
    if (to - from >= MIN_CUT_FRAMES) cuts.push({ from, to });
  }
  dropCrowdedCuts(cuts, fps);
  if (cuts.length > MAX_CUTS) {
    cuts = [...cuts]
      .sort((a, b) => size(b) - size(a))
      .slice(0, MAX_CUTS)
      .sort((a, b) => a.from - b.from);
  }
  return cuts;
}

export function planCuts(input: CutInput): CutPlan {
  const { fps } = input;
  const total = frameCount(input.durationMs, fps);
  if (total <= 0) return { keeps: [], cutCount: 0, cutMs: 0, note: null };

  const cuts = silenceCuts(input, total);
  const cutFrames = cuts.reduce((sum, c) => sum + size(c), 0);
  let keeps = gaps(cuts, total);
  let note: string | null = null;
  // Silence that only fills up a short sound says nothing about how quiet the clip is.
  if (cutFrames > 0 && (cutFrames > soundFrames(input, total) / 2 || total - cutFrames < MIN_KEPT_SEC * fps)) {
    keeps = [{ from: 0, to: total }];
    note = QUIET_NOTE;
  }

  const skip = startFrame(input.startAtMs, fps);
  const later = keeps.map((k) => ({ from: Math.max(k.from, skip), to: k.to })).filter((k) => size(k) > 0);
  // A start past the last kept frame would leave no clip at all, so it is ignored.
  if (later.length > 0) keeps = later;

  const removed = gaps(keeps, total);
  const removedFrames = removed.reduce((sum, r) => sum + size(r), 0);
  return { keeps, cutCount: removed.length, cutMs: Math.round((removedFrames * 1000) / fps), note };
}

/** A plan's cuts, without the start that a re-edit skips on request. */
export function quietCuts({ startAtMs, fps, keeps, cutCount, cutMs }: EditPlan): { count: number; ms: number } {
  const skip = startFrame(startAtMs, fps);
  if (skip === 0 || keeps[0]?.from !== skip) return { count: cutCount, ms: cutMs };
  return { count: cutCount - 1, ms: cutMs - Math.round((skip / fps) * 1000) };
}

/** With no keeps there is no edit, and both time lines are the same. */
export function editedToSourceMs(keeps: readonly KeepRange[], fps: number, ms: number): number {
  let before = 0;
  let end = ms;
  for (const k of keeps) {
    const from = (k.from * 1000) / fps;
    const length = (size(k) * 1000) / fps;
    const into = Math.max(0, ms - before);
    if (into < length - EPSILON) return from + into;
    before += length;
    end = from + length;
  }
  return end;
}

/** A source time inside a cut lands at the start of the next kept piece. */
export function sourceToEditedMs(keeps: readonly KeepRange[], fps: number, ms: number): number {
  if (keeps.length === 0) return ms;
  let before = 0;
  for (const k of keeps) {
    const from = (k.from * 1000) / fps;
    const to = (k.to * 1000) / fps;
    if (ms < to) return before + Math.max(0, ms - from);
    before += to - from;
  }
  return before;
}
