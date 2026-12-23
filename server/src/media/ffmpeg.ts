import path from "node:path";
import { MediaError, type Runner } from "./probe.js";

/** 16 kHz mono 16-bit WAV: small, and enough for speech. Its times are the video's, also when the sound starts late. */
export function audioArgs(input: string, output: string): string[] {
  return ["-nostdin", "-hide_banner", "-v", "error", "-y", "-i", input, "-vn", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", output];
}

/** One frame at `seconds`, scaled to 512 px wide, as JPEG. Seeking before -i is fast. */
export function frameArgs(input: string, seconds: number, output: string): string[] {
  return [
    "-nostdin",
    "-hide_banner",
    "-v",
    "error",
    "-y",
    "-ss",
    seconds.toFixed(3),
    "-i",
    input,
    "-frames:v",
    "1",
    "-vf",
    "scale=512:-2",
    "-q:v",
    "4",
    output,
  ];
}

/** Evenly spaced times inside the clip, avoiding the very first and last moments. */
export function frameTimes(durationMs: number | null, count: number): number[] {
  const seconds = durationMs !== null && durationMs > 0 ? durationMs / 1000 : 1;
  return Array.from({ length: count }, (_, i) => (seconds * (i + 1)) / (count + 1));
}

export async function extractAudio(run: Runner, ffmpeg: string, input: string, output: string, durationMs: number | null, signal?: AbortSignal): Promise<void> {
  // Generous: a few minutes for long clips on a slow laptop.
  const timeoutMs = Math.min(15 * 60_000, 60_000 + 2 * (durationMs ?? 60_000));
  const res = await run(ffmpeg, { args: audioArgs(input, output), timeoutMs, maxOutputBytes: 256 * 1024, ...(signal ? { signal } : {}) });
  if (res.timedOut) throw new MediaError("FFmpeg took too long to pull out the audio.");
  if (res.exitCode !== 0) throw new MediaError(`FFmpeg could not pull out the audio: ${res.stderr.trim().slice(0, 300)}`);
}

export interface Frame {
  readonly name: string;
  readonly seconds: number;
}

/** Writes frame_1.jpg ... frame_N.jpg into `outDir`, one for each time, and returns those FFmpeg could take. */
export async function extractFramesAt(run: Runner, ffmpeg: string, input: string, outDir: string, times: readonly number[], signal?: AbortSignal): Promise<Frame[]> {
  const frames: Frame[] = [];
  for (const [i, t] of times.entries()) {
    const name = `frame_${i + 1}.jpg`;
    const res = await run(ffmpeg, {
      args: frameArgs(input, t, path.join(outDir, name)),
      timeoutMs: 60_000,
      maxOutputBytes: 256 * 1024,
      ...(signal ? { signal } : {}),
    });
    if (res.exitCode === 0 && !res.timedOut) frames.push({ name, seconds: t });
  }
  if (frames.length === 0) throw new MediaError("FFmpeg could not take any still frames from this video.");
  return frames;
}

/** Takes `count` evenly spaced frames and returns their file names. */
export async function extractFrames(
  run: Runner,
  ffmpeg: string,
  input: string,
  outDir: string,
  durationMs: number | null,
  count: number,
  signal?: AbortSignal,
): Promise<string[]> {
  return (await extractFramesAt(run, ffmpeg, input, outDir, frameTimes(durationMs, count), signal)).map((f) => f.name);
}
