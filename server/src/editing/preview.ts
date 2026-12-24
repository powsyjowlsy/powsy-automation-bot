import { mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import type { CaptionPreviewRequest } from "@powsy/shared";
import type { FontStore } from "../fonts/store.js";
import { cleanUp } from "../media/cleanUp.js";
import { MediaError, type Runner } from "../media/probe.js";
import { ProcessStartError } from "../proc/run.js";
import { RequestError } from "../requestError.js";
import type { CaptionLine } from "./captions.js";
import { ffmpeg, ffmpegFeatures, NO_FONT_NOTE, NO_TEXT_NOTE, writeCaptionFiles } from "./render.js";

/*
 * A short clip that shows the captions on a made-up picture. The caption file is made for
 * the size of the finished clips and only then drawn on a smaller picture, so lines break
 * and move as they will in the real thing.
 */

const LENGTH_SEC = 2.5;
const LONGEST_SIDE = 720;
const TIME_LIMIT_MS = 20_000;
const KEPT = 12;

/** Also drawn on a real clip by `npm run check:media`, which compares the two. */
export const PREVIEW_LINES: readonly CaptionLine[] = [
  { startMs: 100, endMs: 1000, text: "Ang ganda nito!" },
  // Ends after the preview does, so that the last picture shows a whole caption.
  { startMs: 1100, endMs: 4000, text: "Longer lines wrap like this, kahit may ñ at ₱199." },
];

export interface PreviewDeps {
  readonly run: Runner;
  readonly findExecutable: (name: string) => Promise<string | null>;
  readonly fonts: Pick<FontStore, "forCaptions">;
  readonly tempDir: string;
}

/** The same shape, small. H.264 needs even numbers. */
export function previewSize({ width, height }: CaptionPreviewRequest["resolution"]): { width: number; height: number } {
  const scale = Math.min(1, LONGEST_SIDE / Math.max(width, height));
  const even = (n: number): number => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** A few flat patches, light and dark, blown up to a soft out-of-focus background. */
export function previewPicture(width: number, height: number): string {
  const patches = "color=c=0x6f7f86:s=16x16:r=30,drawbox=0:0:7:9:0xc9b79c:fill,drawbox=9:2:7:6:0x3f5560:fill,drawbox=0:11:16:5:0x8a6f5c:fill,drawbox=4:7:7:6:0xd9d2c5:fill";
  return `${patches},scale=${width}:${height}:flags=bicubic,setsar=1`;
}

export function previewArgs(resolution: CaptionPreviewRequest["resolution"], output: string): string[] {
  const { width, height } = previewSize(resolution);
  const picture = `${previewPicture(width, height)},ass=captions.ass:fontsdir=fonts,format=yuv420p`;
  return [
    "-nostdin", "-hide_banner", "-nostats", "-y", "-filter_threads", "2",
    "-f", "lavfi", "-i", picture,
    "-t", String(LENGTH_SEC), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "2", "-movflags", "+faststart",
    output,
  ];
}

export class CaptionPreviews {
  private readonly kept = new Map<string, Buffer>();
  private newest: AbortController | null = null;
  /** The newest one, and older ones that are still cleaning up. */
  private readonly running = new Set<Promise<Buffer>>();

  constructor(private readonly deps: PreviewDeps) {}

  /** Only the newest request is worked on: a new one ends the one before it. */
  make(request: CaptionPreviewRequest, signal: AbortSignal): Promise<Buffer> {
    this.newest?.abort();
    const stop = new AbortController();
    this.newest = stop;
    const made = this.draw(request, AbortSignal.any([signal, stop.signal])).finally(() => this.running.delete(made));
    this.running.add(made);
    return made;
  }

  async stop(): Promise<void> {
    this.newest?.abort();
    await Promise.allSettled(this.running);
  }

  private async draw({ look, resolution }: CaptionPreviewRequest, signal: AbortSignal): Promise<Buffer> {
    const { run, findExecutable } = this.deps;
    const fonts = await this.deps.fonts.forCaptions(look.font);
    if (fonts === null) throw new RequestError(503, NO_FONT_NOTE.replace("Captions were left out", "There is no preview"));
    // By the font that is really used: a missing one can be downloaded a moment later.
    const key = JSON.stringify([resolution.width, resolution.height, look.stylePreset, look.size, look.position, look.animation, fonts.main.entry.id]);
    const known = this.kept.get(key);
    if (known !== undefined) return known;

    const exe = await findExecutable("ffmpeg");
    if (exe === null) throw new RequestError(503, "There is no preview: FFmpeg was not found on this computer.");
    const deps = { run, ffmpeg: exe, signal };
    let folder: string | null = null;
    try {
      if (!(await ffmpegFeatures(run, exe, signal)).ass) throw new RequestError(503, NO_TEXT_NOTE.replace("Captions were left out", "There is no preview"));
      folder = await mkdtemp(path.join(this.deps.tempDir, "powsy-preview-"));
      await writeCaptionFiles(folder, { width: resolution.width, height: resolution.height, look, fonts, lines: PREVIEW_LINES });
      await ffmpeg(deps, "make the caption preview", previewArgs(resolution, "preview.mp4"), TIME_LIMIT_MS, folder);
      const clip = await readFile(path.join(folder, "preview.mp4"));
      this.keep(key, clip);
      return clip;
    } catch (error) {
      if (signal.aborted) throw new RequestError(409, "The preview was stopped because a newer one was asked for.", { cause: error });
      if (error instanceof MediaError || error instanceof ProcessStartError) throw new RequestError(503, error.message, { cause: error });
      throw error;
    } finally {
      if (folder !== null) await cleanUp(folder);
    }
  }

  private keep(key: string, clip: Buffer): void {
    this.kept.set(key, clip);
    const [oldest] = this.kept.keys();
    if (this.kept.size > KEPT && oldest !== undefined) this.kept.delete(oldest);
  }
}
