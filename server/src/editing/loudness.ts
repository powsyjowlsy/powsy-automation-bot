import { z } from "zod";

/*
 * Loudness by one gain and a limiter, checked by measuring again. FFmpeg's two-pass
 * loudnorm is not used to change the sound: on quiet, peaky speech it ends far off.
 */

export const SILENT_NOTE = "This clip is almost silent, so its loudness was left alone.";

const SILENT_BELOW_LUFS = -70;
const MAX_GAIN_DB = 30;
const CLOSE_ENOUGH_LU = 0.5;
const NOTE_ABOVE_LU = 1.5;
const MAX_MEASUREMENTS = 3;

/** The loudness filter used only to measure. */
export function measureFilter(targetLufs: number): string {
  return `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:print_format=json`;
}

const ReportSchema = z.object({ input_i: z.string() });

/** The integrated loudness from the last report in FFmpeg's log. Null when there is none. */
export function parseLoudness(stderr: string): number | null {
  const block = [...stderr.matchAll(/\{[^{}]*\}/g)].map((m) => m[0]).findLast((text) => text.includes('"input_i"'));
  if (block === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(block);
  } catch {
    return null;
  }
  const report = ReportSchema.safeParse(json);
  if (!report.success) return null;
  if (report.data.input_i === "-inf") return -Infinity;
  const lufs = Number(report.data.input_i);
  return Number.isFinite(lufs) ? lufs : null;
}

export function isAlmostSilent(lufs: number): boolean {
  return lufs < SILENT_BELOW_LUFS;
}

export function clampGain(db: number): number {
  return Math.min(MAX_GAIN_DB, Math.max(-MAX_GAIN_DB, db));
}

/** The limiter works at a high sample rate, so that it also holds the peaks between samples. */
export function gainChain(gainDb: number): string {
  return `volume=${gainDb.toFixed(2)}dB,aresample=192000,alimiter=limit=0.794:attack=5:release=50:level=false,aresample=48000`;
}

/** One measurement of the sound with the chain at this gain. */
export interface LoudnessTry {
  readonly gain: number;
  readonly lufs: number;
}

export type Correction = { readonly done: false; readonly gain: number } | ({ readonly done: true } & LoudnessTry);

/** Either another gain to measure, or the measured gain that came closest. */
export function correctGain(targetLufs: number, tries: readonly LoudnessTry[]): Correction {
  const off = (t: LoudnessTry): number => Math.abs(t.lufs - targetLufs);
  const last = tries.at(-1);
  if (last === undefined) return { done: false, gain: 0 };
  if (off(last) > CLOSE_ENOUGH_LU && tries.length < MAX_MEASUREMENTS) {
    const gain = clampGain(last.gain + targetLufs - last.lufs);
    if (gain !== last.gain) return { done: false, gain };
  }
  const best = tries.reduce((a, b) => (off(b) < off(a) ? b : a));
  return { done: true, gain: best.gain, lufs: best.lufs };
}

export function loudnessNote(targetLufs: number, lufs: number): string | null {
  if (Math.abs(lufs - targetLufs) <= NOTE_ABOVE_LU) return null;
  return `The loudness ended at ${lufs.toFixed(1)} LUFS; the target is ${targetLufs}.`;
}
