/*
 * Runs the editor on real FFmpeg against clips it makes itself, and reads the results
 * back. Run by hand with `npm run check:media`; it needs FFmpeg and is not part of CI.
 * After `--`, `--only <word>` runs the checks with that word in their name, and
 * `--pictures <folder>` keeps the pictures that the preview check compares.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_EDITOR, type CaptionPreviewRequest, type EditorParams } from "@powsy/shared";
import { z } from "zod";
import { defaultRepoRoot } from "../src/config.js";
import { sourceToEditedMs } from "../src/editing/cuts.js";
import { HDR_NOTE } from "../src/editing/graph.js";
import { SILENT_NOTE } from "../src/editing/loudness.js";
import { CaptionPreviews, PREVIEW_LINES, previewPicture, previewSize } from "../src/editing/preview.js";
import { renderEdit, type RenderedEdit, type RenderEditInput } from "../src/editing/render.js";
import { FontStore } from "../src/fonts/store.js";
import { extractAudio } from "../src/media/ffmpeg.js";
import { probeFile } from "../src/media/probe.js";
import { findExecutable, runProcess } from "../src/proc/run.js";

const { values: cli } = parseArgs({ options: { only: { type: "string", default: "" }, pictures: { type: "string" } } });

const found = async (name: string): Promise<string> => {
  const exe = await findExecutable(name, { env: process.env, platform: process.platform });
  if (exe === null) throw new Error(`${name} was not found on PATH.`);
  return exe;
};

const ffmpeg = await found("ffmpeg");
const ffprobe = await found("ffprobe");
const dir = await mkdtemp(path.join(os.tmpdir(), "powsy-media-"));
const fonts = new FontStore({ builtIn: path.join(defaultRepoRoot(), "server", "fonts"), downloaded: dir });
const signal = new AbortController().signal;
const file = (name: string): string => path.join(dir, name);

async function run(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
  const res = await runProcess(command, { args, timeoutMs: 5 * 60_000 });
  if (res.exitCode !== 0) throw new Error(`${path.basename(command)} failed: ${res.stderr.trim().slice(-500)}`);
  return res;
}

const make = (args: readonly string[]) => run(ffmpeg, ["-nostdin", "-hide_banner", "-v", "error", "-y", ...args]);
const lavfi = (graph: string): string[] => ["-f", "lavfi", "-i", graph];
const FAST = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac"];

/** A test clip: a moving test picture or a flat colour, and a sound given as a lavfi source. */
async function clip(name: string, picture: string, sound: string | null, extra: readonly string[] = FAST): Promise<string> {
  const out = file(name);
  await make([...lavfi(picture), ...(sound === null ? [] : [...lavfi(sound), "-shortest"]), ...extra, out]);
  return out;
}

const moving = (size: string, seconds: number): string => `testsrc2=size=${size}:rate=30:duration=${seconds}`;
const flat = (size: string, seconds: number): string => `color=c=0x404040:size=${size}:rate=30:duration=${seconds}`;
const tone = (seconds: number, quiet?: string): string =>
  `sine=frequency=440:sample_rate=48000:duration=${seconds}${quiet === undefined ? "" : `,volume=0:enable='${quiet}'`}`;

const hash = async (source: string): Promise<string> => createHash("sha256").update(await readFile(source)).digest("hex");
let originals = 0;
const changedOriginals: string[] = [];

interface Options {
  readonly size?: string;
  readonly settings?: Partial<EditorParams>;
  readonly captions?: RenderEditInput["captions"];
  readonly startAtMs?: number;
}

async function edit(name: string, source: string, options: Options = {}): Promise<RenderedEdit> {
  const [width = 540, height = 960] = (options.size ?? "540x960").split("x").map(Number);
  const before = await hash(source);
  const made = await renderEdit(
    { run: runProcess, ffmpeg, ffprobe, fonts, signal },
    {
      source,
      settings: { ...DEFAULT_EDITOR, resolution: { width, height }, ...options.settings },
      trim: "normal",
      startAtMs: options.startAtMs ?? 0,
      reason: null,
      captions: options.captions ?? null,
      maxLengthMs: null,
      notes: [],
      claim: () => ({ output: file(`${name}-edited.mp4`), workDir: file(`${name}-work`) }),
    },
  );
  originals++;
  if ((await hash(source)) !== before) changedOriginals.push(name);
  return made;
}

/* ---------- reading results back ---------- */

const Streams = z.object({
  streams: z.array(z.object({ codec_type: z.string(), duration: z.string().optional(), nb_read_frames: z.string().optional(), color_transfer: z.string().optional() })),
  format: z.object({ tags: z.record(z.string(), z.string()).default({}) }),
});

async function streams(source: string): Promise<z.infer<typeof Streams>> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-print_format", "json", "-count_frames", "-show_streams", "-show_format", source]);
  return Streams.parse(JSON.parse(stdout));
}

/** One frame as red, green and blue bytes. */
async function frame(source: string, seconds: number): Promise<(x: number, y: number) => [number, number, number]> {
  const info = await probeFile(runProcess, ffprobe, source);
  const width = info.width ?? 0;
  const raw = `${source}-${seconds}.rgb`;
  await make(["-ss", String(seconds), "-i", source, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
  const data = await readFile(raw);
  return (x, y) => {
    const at = (y * width + x) * 3;
    return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0];
  };
}

async function heard(source: string): Promise<{ lufs: number; peak: number }> {
  const { stderr } = await run(ffmpeg, ["-nostdin", "-hide_banner", "-nostats", "-i", source, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  return { lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]), peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1]) };
}

/* ---------- the checks ---------- */

type Report = (ok: boolean, name: string, detail: string) => void;
let failures = 0;
const report: Report = (ok, name, detail) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`);
};

/** Sound and picture lengths agree, and no more than two frames of the plan are missing. */
async function inStep(name: string, made: RenderedEdit): Promise<void> {
  const info = await streams(made.outputPath);
  const video = info.streams.find((s) => s.codec_type === "video");
  const audio = info.streams.find((s) => s.codec_type === "audio");
  const gap = Math.abs(Number(video?.duration) - Number(audio?.duration)) * 1000;
  const frames = Number(video?.nb_read_frames);
  const planned = made.plan.keeps.reduce((sum, k) => sum + k.to - k.from, 0);
  report(gap <= 100, `${name}, sound and picture`, `${gap.toFixed(0)} ms apart`);
  report(frames <= planned && frames >= planned - 2, `${name}, frame count`, `${frames} of ${planned} planned`);
}

/** Both tracks of the finished file are as long as expected. */
async function lasts(name: string, made: RenderedEdit, seconds: number): Promise<void> {
  const info = await streams(made.outputPath);
  const [picture, sound] = ["video", "audio"].map((type) => Number(info.streams.find((s) => s.codec_type === type)?.duration));
  const right = (track: number | undefined): boolean => track !== undefined && Math.abs(track - seconds) <= 0.1;
  report(right(picture) && right(sound), `${name}, length`, `picture ${picture?.toFixed(3)} s, sound ${sound?.toFixed(3)} s`);
}

async function cutsAndFit(): Promise<void> {
  const source = await clip("cuts.mp4", moving("1280x720", 20), tone(20, "between(t,5,7.5)+between(t,12,14)"));
  const made = await edit("cuts", source, { size: "1080x1920" });
  const expected = [0, 153, 222, 363, 417, 600];
  const actual = made.plan.keeps.flatMap((k) => [k.from, k.to]);
  const close = actual.length === expected.length && actual.every((n, i) => Math.abs(n - (expected[i] ?? 0)) <= 3);
  report(close && made.plan.cutCount === 2, "cuts", `kept frames ${actual.join(" ")}, ${(made.plan.cutMs / 1000).toFixed(1)} s cut`);
  await inStep("cuts", made);

  // The wide picture sits whole in rows 656 to 1264; above and below is its blurred copy.
  const at = await frame(made.outputPath, 1);
  const detail = (top: number, bottom: number): { sharpness: number; brightness: number } => {
    let steps = 0;
    let light = 0;
    let count = 0;
    for (let y = top; y < bottom; y += 4) {
      for (let x = 0; x < 1079; x++) {
        steps += Math.abs(at(x + 1, y)[1] - at(x, y)[1]);
        light += at(x, y)[1];
        count++;
      }
    }
    return { sharpness: steps / count, brightness: light / count };
  };
  const above = detail(100, 550);
  const middle = detail(700, 1200);
  const below = detail(1370, 1820);
  const blurred = (band: typeof above): boolean => band.brightness > 20 && band.sharpness * 4 < middle.sharpness;
  report(
    made.result.width === 1080 && made.result.height === 1920 && blurred(above) && blurred(below),
    "fit",
    `1080 x 1920, detail above ${above.sharpness.toFixed(2)}, middle ${middle.sharpness.toFixed(2)}, below ${below.sharpness.toFixed(2)}`,
  );
}

async function mostlyQuiet(): Promise<void> {
  const source = await clip("mostly-quiet.mp4", flat("270x480", 8), tone(8, "gt(t,2)"));
  const made = await edit("mostly-quiet", source, { size: "270x480" });
  report(made.plan.cutCount === 0 && made.result.notes.some((n) => n.includes("nothing was cut")), "mostly quiet", made.result.notes.join(" "));
}

/** Syllable-like swells with a few sharp clicks, the hard case for a loudness target. */
const speech = (level: number): string =>
  `aevalsrc='${level}*((sin(2*PI*180*t)+0.5*sin(2*PI*730*t))*pow(abs(sin(2*PI*2.3*t)),3)+6*sin(2*PI*1200*t)*lt(mod(t,1.7),0.004))':s=48000:d=12`;

async function loudness(label: string, sound: string): Promise<void> {
  const source = await clip(`${label}.mp4`, flat("270x480", 12), sound);
  const made = await edit(label, source, { size: "270x480", settings: { trimSilence: { ...DEFAULT_EDITOR.trimSilence, enabled: false } } });
  const before = await heard(source);
  const after = await heard(made.outputPath);
  report(
    Math.abs(after.lufs + 14) <= 1.5 && after.peak <= -1,
    `loudness, ${label} sound`,
    `${before.lufs} to ${after.lufs} LUFS, true peak ${after.peak} dBFS`,
  );
}

async function captions(): Promise<void> {
  const source = await clip("captions.mp4", flat("540x960", 6), tone(6));
  const lines = [
    { startSec: 1, endSec: 2, text: "Sulit na sulit ito" },
    { startSec: 3.5, endSec: 4.5, text: "Ninety nine pesos {lang}" },
  ];
  const made = await edit("captions", source, { captions: { lines } });
  const white = async (seconds: number): Promise<{ count: number; outside: number }> => {
    const at = await frame(made.outputPath, seconds);
    let count = 0;
    let outside = 0;
    for (let y = 0; y < 960; y++) {
      for (let x = 0; x < 540; x++) {
        if (at(x, y).every((c) => c > 200)) {
          count++;
          // Inside the side margins, in the lower part, above the platforms' own text.
          if (x < 40 || x > 500 || y < 480 || y > 755) outside++;
        }
      }
    }
    return { count, outside };
  };
  const shown = [await white(1.5), await white(4)];
  const hidden = [await white(0.5), await white(2.7), await white(5.5)];
  report(
    made.result.captionsBurned && shown.every((f) => f.count > 300 && f.outside === 0) && hidden.every((f) => f.count === 0),
    "captions",
    `white pixels during the lines ${shown.map((f) => f.count).join(", ")}, between them ${hidden.map((f) => f.count).join(", ")}`,
  );
}

/** The columns and rows between which a frame has white in it. */
async function whiteArea(source: string, seconds: number): Promise<{ wide: number; high: number; middle: number }> {
  const at = await frame(source, seconds);
  const [xs, ys]: [number[], number[]] = [[], []];
  for (let y = 0; y < 960; y++) {
    for (let x = 0; x < 540; x++) {
      if (!at(x, y).every((c) => c > 200)) continue;
      xs.push(x);
      ys.push(y);
    }
  }
  const [left, right] = [xs.reduce((a, b) => Math.min(a, b), 540), xs.reduce((a, b) => Math.max(a, b), 0)];
  const [top, bottom] = [ys.reduce((a, b) => Math.min(a, b), 960), ys.reduce((a, b) => Math.max(a, b), 0)];
  return { wide: right - left + 1, high: bottom - top + 1, middle: (top + bottom) / 2 };
}

/** The white card grows from its middle, and ends as it is drawn without an animation. */
async function captionPop(): Promise<void> {
  const source = await clip("pop.mp4", flat("540x960", 2), tone(2));
  const lines = [{ startSec: 0.5, endSec: 1.8, text: "Sulit na sulit ito mga besh, \u20b199 lang ang bawat piraso" }];
  const card = { ...DEFAULT_EDITOR.burnCaptions, enabled: true, stylePreset: "card", font: "poppins" } as const;
  const still = await edit("pop-still", source, { captions: { lines }, settings: { burnCaptions: card } });
  const pop = await edit("pop", source, { captions: { lines }, settings: { burnCaptions: { ...card, animation: "pop" } } });
  const [end, grown, small] = [await whiteArea(still.outputPath, 1.2), await whiteArea(pop.outputPath, 1.2), await whiteArea(pop.outputPath, 0.61)];
  report(
    end.wide === grown.wide && end.high === grown.high && small.wide < grown.wide && small.wide > grown.wide * 0.8 && Math.abs(small.middle - grown.middle) <= 2,
    "captions, pop",
    `the card grew from ${small.wide} x ${small.high} to ${grown.wide} x ${grown.high}; without the animation it is ${end.wide} x ${end.high}`,
  );
}

type PreviewLook = CaptionPreviewRequest["look"];

const PREVIEW_CHECKS: readonly { readonly name: string; readonly size: string; readonly look: PreviewLook }[] = [
  { name: "bold, slide up", size: "1080x1920", look: { stylePreset: "bold", size: "large", position: "low", font: "anton", animation: "slide" } },
  { name: "clean, slide up", size: "1920x1080", look: { stylePreset: "clean", size: "medium", position: "low", font: "montserrat", animation: "slide" } },
  { name: "card, pop", size: "1080x1920", look: { stylePreset: "card", size: "medium", position: "middle", font: "poppins", animation: "pop" } },
  { name: "soft, fade", size: "1080x1920", look: { stylePreset: "soft", size: "small", position: "low", font: "inter", animation: "fade" } },
  { name: "boxed, still", size: "1080x1080", look: { stylePreset: "boxed", size: "medium", position: "low", font: "bebas-neue", animation: "none" } },
];

/** Moments to compare: the first caption, none, the second one 67 ms after it starts, and later. */
const PREVIEW_MOMENTS = { first: 0.65, none: 1.04, moving: 1.16, stopped: 2.3 } as const;

interface Area {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The part of a picture that differs from the same picture without a caption. */
function changedArea(picture: Buffer, empty: Buffer, width: number): Area {
  let [left, right, top, bottom] = [width, -1, picture.length, -1];
  for (let i = 0; i < picture.length; i += 3) {
    if (![0, 1, 2].some((c) => Math.abs((picture[i + c] ?? 0) - (empty[i + c] ?? 0)) > 24)) continue;
    const [x, y] = [(i / 3) % width, Math.floor(i / 3 / width)];
    [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
  }
  return { left, right, top, bottom };
}

/** The same picture and lines go through the editor at full size and through the preview. */
async function likePreview({ name, size, look }: (typeof PREVIEW_CHECKS)[number], index: number): Promise<void> {
  const [width = 0, height = 0] = size.split("x").map(Number);
  const small = previewSize({ width, height });
  const source = await clip(`like-${index}.mp4`, `${previewPicture(width, height)},trim=duration=4.5`, tone(4.5));
  const made = await edit(`like-${index}`, source, {
    size,
    settings: { burnCaptions: { ...DEFAULT_EDITOR.burnCaptions, ...look, enabled: true } },
    captions: { lines: PREVIEW_LINES.map(({ startMs, endMs, text }) => ({ startSec: startMs / 1000, endSec: endMs / 1000, text })) },
  });
  const previews = new CaptionPreviews({ run: runProcess, findExecutable: () => Promise.resolve(ffmpeg), fonts, tempDir: dir });
  const preview = file(`like-${index}-preview.mp4`);
  await writeFile(preview, await previews.make({ look, resolution: { width, height } }, signal));

  const shot = async (video: string, seconds: number, label: string): Promise<Buffer> => {
    const raw = file(`like-${index}-${label}.rgb`);
    const picture = ["-ss", String(seconds), "-i", video, "-frames:v", "1", "-vf", `scale=${small.width}:${small.height}:flags=area`];
    await make([...picture, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
    if (cli.pictures !== undefined) await make([...picture, path.join(cli.pictures, `${index}-${label}.png`)]);
    return readFile(raw);
  };
  const [realEmpty, previewEmpty] = [await shot(made.outputPath, PREVIEW_MOMENTS.none, "none-clip"), await shot(preview, PREVIEW_MOMENTS.none, "none-preview")];
  for (const moment of ["first", "moving", "stopped"] as const) {
    const real = await shot(made.outputPath, PREVIEW_MOMENTS[moment], `${moment}-clip`);
    const shown = await shot(preview, PREVIEW_MOMENTS[moment], `${moment}-preview`);
    const [a, b] = [changedArea(real, realEmpty, small.width), changedArea(shown, previewEmpty, small.width)];
    const apart = Math.max(...(["left", "right", "top", "bottom"] as const).map((side) => Math.abs(a[side] - b[side])));
    let far = 0;
    for (let i = 0; i < real.length; i++) if (Math.abs((real[i] ?? 0) - (shown[i] ?? 0)) > 80) far++;
    const share = (100 * far) / real.length;
    const place = ({ left, right, top, bottom }: Area): string => `${left}-${right} x ${top}-${bottom}`;
    report(
      a.right > a.left && apart <= 2 && share <= 1,
      `preview, ${name}, ${moment}`,
      `caption at ${place(a)} in the clip and ${place(b)} in the preview; ${share.toFixed(2)}% of the picture differs`,
    );
  }
}

async function watermark(): Promise<void> {
  const mark = file("mark.png");
  await make([...lavfi("color=c=red:size=200x100"), "-frames:v", "1", mark]);
  const source = await clip("mark.mp4", flat("540x960", 2), tone(2));
  const made = await edit("mark", source, { settings: { watermarkPath: mark } });
  const at = await frame(made.outputPath, 1);
  const red = (x: number, y: number): boolean => {
    const [r, g, b] = at(x, y);
    return r > 180 && g < 80 && b < 80;
  };
  // 98 x 50 pixels, 27 from the right and 77 from the top.
  const inside = red(418, 80) && red(510, 124);
  const outside = !red(410, 100) && !red(518, 100) && !red(464, 72) && !red(464, 132);
  report(inside && outside, "watermark", "red mark in the top right corner");
}

async function rotated(): Promise<void> {
  const flatClip = file("flat.mp4");
  await make([...lavfi("color=c=red:size=320x360:rate=30:duration=3"), ...lavfi("color=c=blue:size=320x360:rate=30:duration=3"), "-filter_complex", "hstack", "-c:v", "libx264", flatClip]);
  const source = file("rotated.mp4");
  await make(["-display_rotation", "90", "-i", flatClip, "-c", "copy", source]);
  const made = await edit("rotated", source, { size: "360x640" });
  const at = await frame(made.outputPath, 1);
  const top = at(10, 40);
  const bottom = at(350, 600);
  report(top[2] > 180 && top[0] < 80 && bottom[0] > 180 && bottom[2] < 80, "rotated clip", "came out upright and fills the frame");
}

async function hdrAndLocation(): Promise<void> {
  const source = await clip("hdr.mp4", moving("540x960", 3), tone(3), [
    "-vf", "setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc,format=yuv420p10le",
    "-c:v", "libx264", "-preset", "ultrafast", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", "-c:a", "aac",
    "-metadata", "location=+14.5995+120.9842/",
  ]);
  const made = await edit("hdr", source);
  const before = await streams(source);
  const after = await streams(made.outputPath);
  const transfer = (info: typeof before): string => info.streams.find((s) => s.codec_type === "video")?.color_transfer ?? "none";
  report(
    transfer(before) === "arib-std-b67" && transfer(after) === "bt709" && !made.result.notes.includes(HDR_NOTE),
    "HDR clip",
    `colour went from ${transfer(before)} to ${transfer(after)}`,
  );
  const located = (tags: Record<string, string>): boolean => Object.keys(tags).some((key) => key.toLowerCase().includes("location"));
  report(located(before.format.tags) && !located(after.format.tags), "location tag", "in the original, not in the edited clip");
}

async function noSound(): Promise<void> {
  const source = await clip("mute.mp4", moving("540x960", 3), null);
  const made = await edit("mute", source);
  report(!made.result.hasAudio && made.plan.cutCount === 0 && made.result.notes.length === 0, "no sound", "a silent clip was written");
}

async function silentSound(): Promise<void> {
  const source = await clip("silent.mp4", moving("270x480", 3), "anullsrc=r=48000:cl=mono:d=3");
  const made = await edit("silent", source, { size: "270x480" });
  report(made.result.hasAudio && made.result.notes.includes(SILENT_NOTE), "silent sound", made.result.notes.join(" "));
}

async function variableWebm(): Promise<void> {
  // Two frames in three are dropped after the first second, so the frame rate varies.
  const source = file("vfr.webm");
  await make([
    ...lavfi(moving("540x960", 8)), ...lavfi(tone(8, "between(t,3,5)")),
    "-vf", "select='lt(n,30)+not(mod(n,3))'", "-fps_mode", "vfr",
    "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M", "-c:a", "libopus", source,
  ]);
  const made = await edit("vfr", source);
  report(made.plan.cutCount === 1, "WebM, variable frame rate", `${made.plan.cutCount} cut, ${((made.result.durationMs ?? 0) / 1000).toFixed(2)} s`);
  await inStep("WebM", made);
}

const WEBM = ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1M", "-c:a", "libopus"];

/** When FFmpeg's log says the first black picture or silence ends, in seconds. */
async function firstEnd(source: string, filter: readonly string[], name: string): Promise<number> {
  const { stderr } = await run(ffmpeg, ["-nostdin", "-hide_banner", "-nostats", "-i", source, ...filter, "-f", "null", "-"]);
  return Number(new RegExp(`${name}:\\s*([\\d.]+)`).exec(stderr)?.[1]);
}

const soundReturns = (source: string): Promise<number> => firstEnd(source, ["-vn", "-af", "silencedetect=noise=-35dB:d=0.1"], "silence_end");

/** The picture turns white and the sound returns at 5 s; the picture track only starts at 0.5 s. */
async function latePicture(ending: "mp4" | "webm"): Promise<void> {
  const source = file(`late-picture.${ending}`);
  await make([
    "-itsoffset", "0.5", ...lavfi("color=c=black:size=270x480:rate=30:duration=7.5,drawbox=color=white:t=fill:enable='gte(t,4.499)'"),
    ...lavfi(tone(8, "between(t,3,5)")), ...(ending === "mp4" ? FAST : WEBM), source,
  ]);
  const made = await edit(`late-picture-${ending}`, source, { size: "270x480" });
  const planned = sourceToEditedMs(made.plan.keeps, made.plan.fps, 5000) / 1000;
  const white = await firstEnd(made.outputPath, ["-an", "-vf", "blackdetect=d=0.1"], "black_end");
  const sound = await soundReturns(made.outputPath);
  report(
    made.plan.cutCount === 1 && Math.abs(white - sound) <= 0.05 && Math.abs(sound - planned) <= 0.05,
    `picture starts late, ${ending}`,
    `flash at ${white.toFixed(2)} s, sound at ${sound.toFixed(2)} s, planned ${planned.toFixed(2)} s`,
  );
}

async function lateSound(): Promise<void> {
  const source = file("late-sound.mp4");
  await make([...lavfi(flat("270x480", 4)), "-itsoffset", "0.5", ...lavfi(tone(3.5, "between(t,1,1.5)")), ...FAST, source]);
  const wav = file("late-sound.wav");
  await extractAudio(runProcess, ffmpeg, source, wav, 4000);
  // The gap at the start is the first silence, the quiet part the second.
  const { stderr } = await run(ffmpeg, ["-nostdin", "-hide_banner", "-nostats", "-i", wav, "-af", "silencedetect=noise=-35dB:d=0.1", "-f", "null", "-"]);
  const ends = [...stderr.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  report(ends.length === 2 && Math.abs((ends[0] ?? 0) - 0.5) <= 0.05 && Math.abs((ends[1] ?? 0) - 2) <= 0.05, "sound starts late, WAV", `sound returns at ${ends.join(" and ")} s, 0.5 and 2 s in the video`);
}

async function noStoredLength(): Promise<void> {
  const source = file("live.webm");
  await make([...lavfi(moving("270x480", 8)), ...lavfi(tone(8, "between(t,3,5)")), ...WEBM, "-f", "webm", "-live", "1", source]);
  const stored = (await probeFile(runProcess, ffprobe, source)).durationMs;
  const made = await edit("live", source, { size: "270x480" });
  report(stored === null && made.plan.cutCount === 1 && Math.abs((made.plan.sourceDurationMs ?? 0) - 8000) <= 50, "WebM without a length", `read as ${made.plan.sourceDurationMs} ms, ${made.plan.cutCount} cut`);
  await inStep("WebM without a length", made);
}

async function shortSound(): Promise<void> {
  const source = file("short-sound.mp4");
  await make([...lavfi(flat("270x480", 20)), ...lavfi(tone(3)), ...FAST, source]);
  const made = await edit("short-sound", source, { size: "270x480" });
  await lasts("short sound", made, 20);
  const { stderr } = await run(ffmpeg, ["-nostdin", "-hide_banner", "-nostats", "-i", made.outputPath, "-vn", "-af", "silencedetect=noise=-60dB:d=1", "-f", "null", "-"]);
  const quietFrom = Number(/silence_start:\s*([\d.]+)/.exec(stderr)?.[1]);
  const { lufs } = await heard(made.outputPath);
  report(
    made.plan.cutCount === 0 && Math.abs(quietFrom - 3) <= 0.1 && Math.abs(lufs + 14) <= 1.5 && made.result.notes.length === 1,
    "short sound, silence",
    `silent from ${quietFrom.toFixed(2)} s, ${lufs} LUFS. ${made.result.notes.join(" ")}`,
  );

  const late = await edit("short-sound-late", source, { size: "270x480", startAtMs: 5000 });
  await lasts("short sound, started after it ends", late, 15);
}

/** Quiet from 1 to 2 s and from 4 s to the end of the sound at 5 s; the picture turns white when the sound returns. */
async function shortSoundWithQuiet(): Promise<void> {
  const source = file("short-quiet.mp4");
  await make([
    ...lavfi("color=c=black:size=270x480:rate=30:duration=20,drawbox=color=white:t=fill:enable='gte(t,1.999)'"),
    ...lavfi(tone(5, "between(t,1,2)+gte(t,4)")), ...FAST, source,
  ]);
  const made = await edit("short-quiet", source, { size: "270x480" });
  await lasts("short sound with quiet parts", made, 18.3);
  const white = await firstEnd(made.outputPath, ["-an", "-vf", "blackdetect=d=0.1"], "black_end");
  const sound = await soundReturns(made.outputPath);
  report(made.plan.cutCount === 2 && Math.abs(white - sound) <= 0.05, "short sound with quiet parts, cuts", `kept frames ${made.plan.keeps.flatMap((k) => [k.from, k.to]).join(" ")}, flash at ${white.toFixed(2)} s, sound at ${sound.toFixed(2)} s`);
}

async function shortPicture(): Promise<void> {
  const source = file("short-picture.mp4");
  await make([...lavfi(flat("270x480", 5)), ...lavfi(tone(8)), ...FAST, source]);
  const made = await edit("short-picture", source, { size: "270x480" });
  await lasts("short picture", made, 5);
}

async function widePixels(): Promise<void> {
  // A box that is square only when the pixels are shown 4:3 wide.
  const source = file("pixels.mp4");
  await make([...lavfi("color=c=black:size=1440x1080:rate=30:duration=1,drawbox=x=585:y=360:w=270:h=360:color=white:t=fill,setsar=4/3"), ...FAST, source]);
  const made = await edit("pixels", source, { size: "360x640" });
  const at = await frame(made.outputPath, 0.5);
  const run = (dx: number, dy: number): number => {
    let n = 0;
    while (at(180 + n * dx, 320 + n * dy)[1] > 128) n++;
    return n;
  };
  const wide = run(1, 0) + run(-1, 0);
  const high = run(0, 1) + run(0, -1);
  report(wide > 60 && wide < 76 && Math.abs(wide - high) <= 3, "wide pixels", `a square came out ${wide} by ${high}`);
}

async function manyCuts(): Promise<void> {
  const source = await clip("many.mp4", flat("270x480", 91), tone(91, "gte(mod(t,1.3),0.6)"));
  const made = await edit("many", source, { size: "270x480", settings: { trimSilence: { enabled: true, noiseDb: -35, minDurationSec: 0.5 } } });
  report(made.plan.cutCount === 60, "60 cuts", `${made.plan.cutCount} cuts from 70 quiet stretches`);
  await inStep("60 cuts", made);
}

async function timing(): Promise<void> {
  const source = await clip("minute.mp4", moving("1080x1920", 60), tone(60, "lt(mod(t,10),1.5)"));
  const started = performance.now();
  await edit("minute", source, { size: "1080x1920" });
  const seconds = (performance.now() - started) / 1000;
  report(seconds <= 60, "60 s of 1080p", `edited in ${seconds.toFixed(1)} s`);
}

async function guarded(name: string, check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    report(false, name, error instanceof Error ? error.message : String(error));
  }
}

const started = performance.now();
try {
  if (cli.pictures !== undefined) await mkdir(cli.pictures, { recursive: true });
  const wanted = ([name]: [string, () => Promise<void>]): boolean => name.includes(cli.only);
  const all: [string, () => Promise<void>][] = [
    ["cuts and fit", cutsAndFit],
    ["60 cuts", manyCuts],
    ["mostly quiet", mostlyQuiet],
    ["loudness, quiet", () => loudness("quiet", speech(0.062))],
    ["loudness, loud", () => loudness("loud", "sine=frequency=440:sample_rate=48000:duration=12,volume=7")],
    ["loudness, even", () => loudness("even", tone(12))],
    ["captions", captions],
    ["captions, pop", captionPop],
    ...PREVIEW_CHECKS.map((check, i): [string, () => Promise<void>] => [`preview, ${check.name}`, () => likePreview(check, i)]),
    ["watermark", watermark],
    ["rotated clip", rotated],
    ["HDR clip", hdrAndLocation],
    ["no sound", noSound],
    ["silent sound", silentSound],
    ["WebM", variableWebm],
    ["late picture, MP4", () => latePicture("mp4")],
    ["late picture, WebM", () => latePicture("webm")],
    ["late sound", lateSound],
    ["no stored length", noStoredLength],
    ["short sound", shortSound],
    ["short sound with quiet parts", shortSoundWithQuiet],
    ["short picture", shortPicture],
    ["wide pixels", widePixels],
  ];
  const queue = all.filter(wanted);
  // Two at a time: the clips don't share anything.
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await guarded(...next);
  };
  await Promise.all([worker(), worker()]);
  // Alone, so that nothing else slows it down.
  if (wanted(["60 s of 1080p", timing])) await guarded("60 s of 1080p", timing);
  report(changedOriginals.length === 0, "originals", changedOriginals.length === 0 ? `all ${originals} unchanged (SHA-256)` : `changed: ${changedOriginals.join(", ")}`);
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
console.log(`${failures === 0 ? "All checks passed" : `${failures} checks failed`} in ${((performance.now() - started) / 1000).toFixed(0)} s.`);
process.exitCode = failures === 0 ? 0 : 1;
