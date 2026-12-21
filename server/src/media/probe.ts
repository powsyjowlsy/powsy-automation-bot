import { z } from "zod";
import type { RunOptions, RunResult } from "../proc/run.js";

export interface ProbeInfo {
  readonly formatName: string;
  readonly durationMs: number | null;
  /** As displayed: width and height are swapped for clips recorded rotated 90 degrees. */
  readonly width: number | null;
  readonly height: number | null;
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
}

export class MediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaError";
  }
}

const StreamSchema = z
  .object({
    codec_type: z.string().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    tags: z.object({ rotate: z.string().optional() }).loose().optional(),
    side_data_list: z.array(z.object({ rotation: z.number().optional() }).loose()).optional(),
  })
  .loose();

const ProbeSchema = z.object({
  streams: z.array(StreamSchema).default([]),
  format: z.object({ format_name: z.string(), duration: z.string().optional() }).loose(),
});

function rotation(s: z.infer<typeof StreamSchema>): number {
  const side = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation;
  const tag = s.tags?.rotate !== undefined ? Number(s.tags.rotate) : undefined;
  const deg = side ?? tag ?? 0;
  return Number.isFinite(deg) ? Math.abs(Math.round(deg)) % 180 : 0;
}

export function parseProbe(stdout: string): ProbeInfo | null {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return null;
  }
  const parsed = ProbeSchema.safeParse(json);
  if (!parsed.success) return null;
  const { streams, format } = parsed.data;
  const video = streams.find((s) => s.codec_type === "video");
  const seconds = format.duration !== undefined ? Number(format.duration) : NaN;
  const turned = video !== undefined && rotation(video) === 90;
  const w = video?.width ?? null;
  const h = video?.height ?? null;
  return {
    formatName: format.format_name,
    durationMs: Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null,
    width: turned ? h : w,
    height: turned ? w : h,
    hasVideo: video !== undefined,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}

/** ffprobe's format names that each accepted extension may carry. */
const FORMAT_NAMES: Readonly<Record<string, readonly string[]>> = {
  ".mp4": ["mp4", "mov"],
  ".mov": ["mov", "mp4"],
  ".webm": ["webm"],
};

/** The container really is what the extension says (an .mp4 that is an MP4, not a renamed file). */
export function formatMatchesExtension(formatName: string, ext: string): boolean {
  const names = formatName.split(",").map((n) => n.trim().toLowerCase());
  return (FORMAT_NAMES[ext] ?? []).some((n) => names.includes(n));
}

export type Runner = (command: string, options: RunOptions) => Promise<RunResult>;

export async function probeFile(run: Runner, ffprobe: string, file: string, signal?: AbortSignal): Promise<ProbeInfo> {
  const res = await run(ffprobe, {
    args: ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    timeoutMs: 30_000,
    maxOutputBytes: 1024 * 1024,
    ...(signal ? { signal } : {}),
  });
  if (res.timedOut) throw new MediaError("ffprobe took longer than 30 seconds.");
  if (res.exitCode !== 0) throw new MediaError("ffprobe could not read this file. It may be damaged or not a video.");
  const info = parseProbe(res.stdout);
  if (info === null) throw new MediaError("ffprobe's report could not be read.");
  return info;
}
