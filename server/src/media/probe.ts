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
  /** How the picture's brightness is coded; tells HDR clips apart. */
  readonly colorTransfer: string | null;
  /** Width of one pixel for a height of 1, as displayed. 1 when the file doesn't say. */
  readonly pixelShape: number;
  /** Where each track ends, counted from the start of the file; the file's length when the track doesn't say. */
  readonly videoDurationMs: number | null;
  /** Null when there is no sound track. */
  readonly audioDurationMs: number | null;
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
    start_time: z.string().optional(),
    duration: z.string().optional(),
    sample_aspect_ratio: z.string().optional(),
    color_transfer: z.string().optional(),
    tags: z.object({ rotate: z.string().optional(), DURATION: z.string().optional() }).loose().optional(),
    side_data_list: z.array(z.object({ rotation: z.number().optional() }).loose()).optional(),
  })
  .loose();

const ProbeSchema = z.object({
  streams: z.array(StreamSchema).default([]),
  format: z.object({ format_name: z.string(), start_time: z.string().optional(), duration: z.string().optional() }).loose(),
});

function rotation(s: z.infer<typeof StreamSchema>): number {
  const side = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation;
  const tag = s.tags?.rotate !== undefined ? Number(s.tags.rotate) : undefined;
  const deg = side ?? tag ?? 0;
  return Number.isFinite(deg) ? Math.abs(Math.round(deg)) % 180 : 0;
}

/** Seconds as ffprobe writes them ("12.5"), or the clock form in Matroska tags ("00:00:12.500000000"). */
function toMs(text: string | undefined): number | null {
  if (text === undefined) return null;
  const clock = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(text);
  const seconds = clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : Number(text);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
}

/** A start time can be a little below 0. */
function startMs(text: string | undefined): number {
  const seconds = Number(text ?? 0);
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
}

function pixelShape(text: string | undefined): number {
  const [, wide, high] = /^(\d+):(\d+)$/.exec(text ?? "") ?? [];
  const shape = Number(wide) / Number(high);
  return Number.isFinite(shape) && shape > 0 ? shape : 1;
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
  const audio = streams.find((s) => s.codec_type === "audio");
  const durationMs = toMs(format.duration);
  const trackMs = (s: z.infer<typeof StreamSchema>): number | null => {
    // A stream's duration counts from its own start; the Matroska tag from the start of the file.
    const own = toMs(s.duration);
    if (own !== null) return Math.max(0, own + startMs(s.start_time) - startMs(format.start_time));
    return toMs(s.tags?.DURATION) ?? durationMs;
  };
  const turned = video !== undefined && rotation(video) === 90;
  const w = video?.width ?? null;
  const h = video?.height ?? null;
  const shape = pixelShape(video?.sample_aspect_ratio);
  return {
    formatName: format.format_name,
    durationMs,
    width: turned ? h : w,
    height: turned ? w : h,
    hasVideo: video !== undefined,
    hasAudio: audio !== undefined,
    colorTransfer: video?.color_transfer ?? null,
    pixelShape: turned ? 1 / shape : shape,
    videoDurationMs: video === undefined ? null : trackMs(video),
    audioDurationMs: audio === undefined ? null : trackMs(audio),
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
