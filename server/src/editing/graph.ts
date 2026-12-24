import type { KeepRange } from "@powsy/shared";

/*
 * FFmpeg filter graphs and argument lists. Only numbers go into a graph: every file is
 * named by its own argument, apart from captions.ass and the fonts folder, which FFmpeg
 * finds in its working folder.
 */

export const HDR_NOTE = "This HDR clip may look washed out: this FFmpeg has no HDR filters.";

export function isHdr(colorTransfer: string | null): boolean {
  return colorTransfer === "arib-std-b67" || colorTransfer === "smpte2084";
}

const TONE_MAP =
  "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
/** Some camcorders store narrow pixels that are meant to be shown wider. */
const SQUARE_PIXELS = "scale=trunc(iw*sar/2)*2:ih,setsar=1";
const SAMPLE_RATE = 48_000;
/** Shapes closer than this fill the frame; others are shown whole. */
const SHAPE_TOLERANCE = 0.01;

export interface CutGraphInput {
  readonly fps: number;
  readonly keeps: readonly KeepRange[];
  /** Frames in the longer of the picture and sound tracks. */
  readonly sourceFrames: number;
}

export interface VideoGraphInput extends CutGraphInput {
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number | null;
  readonly sourceHeight: number | null;
  /** Width of one source pixel for a height of 1, as displayed. */
  readonly pixelShape: number;
  /** Only when the source is HDR and FFmpeg has the filters. */
  readonly toneMap: boolean;
  /** The image is the second input. */
  readonly watermark: boolean;
  readonly captions: boolean;
}

export function selectExpression(keeps: readonly KeepRange[]): string {
  return keeps.map((k) => `between(n,${k.from},${k.to - 1})`).join("+");
}

/** True when nothing has to be selected: one piece that covers both tracks. */
function wholeClip({ keeps, sourceFrames }: CutGraphInput): boolean {
  const [only] = keeps;
  return keeps.length === 1 && only !== undefined && only.from === 0 && only.to >= sourceFrames;
}

function even(value: number): number {
  return 2 * Math.round(value / 2);
}

function fitFilters(input: VideoGraphInput): string {
  const { width: w, height: h, sourceWidth, sourceHeight, pixelShape } = input;
  const cover = (bw: number, bh: number): string => `scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh}`;
  if (sourceWidth !== null && sourceHeight !== null && Math.abs((sourceWidth * pixelShape) / sourceHeight / (w / h) - 1) <= SHAPE_TOLERANCE) {
    return `${cover(w, h)},setsar=1`;
  }
  // The blurred background is made small first, which is much faster.
  const background = `${cover(even(w / 8), even(h / 8))},gblur=sigma=6,scale=${w}:${h},setsar=1`;
  return (
    `split[a][b];[a]${background}[bg];` +
    `[b]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`
  );
}

/** The picture chain, ending in [v]. */
export function videoGraph(input: VideoGraphInput): string {
  const { fps, width, height } = input;
  const filters = [
    ...(input.toneMap ? [TONE_MAP] : []),
    // From time 0, like the sound: a picture that starts late keeps its first frame until then.
    `fps=${fps}:start_time=0`,
    ...(wholeClip(input) ? [] : [`select='${selectExpression(input.keeps)}'`]),
    `setpts=N/${fps}/TB`,
    ...(input.pixelShape === 1 ? [] : [SQUARE_PIXELS]),
    fitFilters(input),
  ];
  let graph = `[0:v:0]${filters.join(",")}`;
  if (input.watermark) {
    graph += `[m];[1:v]scale=${even(width * 0.18)}:-2[w];[m][w]overlay=W-w-${Math.round(width * 0.05)}:${Math.round(height * 0.08)}`;
  }
  if (input.captions) graph += ",ass=captions.ass:fontsdir=fonts";
  return `${graph},format=yuv420p[v]`;
}

/**
 * The sound chain, ending in [a]. One audio block is as long as one video frame, so the
 * same frame numbers cut both and they cannot drift apart. `tail` is added after the cuts.
 */
export function audioGraph(input: CutGraphInput, tail: string | null): string {
  const filters = [
    `aresample=${SAMPLE_RATE}:async=1:first_pts=0`,
    // Sound that ends before the picture goes on as silence; longer sound is left as it is.
    `apad=whole_len=${(input.sourceFrames * SAMPLE_RATE) / input.fps}`,
    `asetnsamples=n=${SAMPLE_RATE / input.fps}:p=1`,
    ...(wholeClip(input) ? [] : [`aselect='${selectExpression(input.keeps)}'`]),
    "asetpts=N/SR/TB",
    ...(tail === null ? [] : [tail]),
  ];
  return `[0:a:0]${filters.join(",")}[a]`;
}

const INPUT_FLAGS = ["-nostdin", "-hide_banner", "-nostats"] as const;

/** Silences are looked for at 0.3 s at most, so caption times can be moved to short pauses too. */
export function detectArgs(input: string, noiseDb: number, minDurationSec: number): string[] {
  const filter = `silencedetect=noise=${noiseDb}dB:d=${Math.min(0.3, minDurationSec)}`;
  return [...INPUT_FLAGS, "-i", input, "-vn", "-af", filter, "-f", "null", "-"];
}

/** Reads one track to its end without decoding it. The last `out_time_us` it prints is where the track ends. */
export function lengthArgs(input: string, track: "v" | "a"): string[] {
  return [...INPUT_FLAGS, "-progress", "pipe:1", "-i", input, "-map", `0:${track}:0`, "-c", "copy", "-f", "null", "-"];
}

export function measureArgs(input: string, graph: string): string[] {
  return [...INPUT_FLAGS, "-i", input, "-filter_complex", graph, "-map", "[a]", "-f", "null", "-"];
}

export interface RenderArgsInput {
  readonly input: string;
  readonly watermarkPath: string | null;
  readonly graph: string;
  readonly hasAudio: boolean;
  readonly fps: number;
  readonly output: string;
}

/** Camera details such as the location are not copied to the new file. */
export function renderArgs({ input, watermarkPath, graph, hasAudio, fps, output }: RenderArgsInput): string[] {
  return [
    ...INPUT_FLAGS,
    "-y",
    "-i",
    input,
    ...(watermarkPath === null ? [] : ["-i", watermarkPath]),
    "-filter_complex",
    graph,
    "-map",
    "[v]",
    ...(hasAudio ? ["-map", "[a]"] : ["-an"]),
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-r",
    String(fps),
    ...(hasAudio ? ["-c:a", "aac", "-b:a", "160k", "-ar", String(SAMPLE_RATE)] : []),
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    output,
  ];
}
