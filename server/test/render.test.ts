import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_EDITOR, type EditPlan, type EditorParams } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectSilences, ffmpegFeatures, measureLoudness, renderEdit, type RenderEditInput } from "../src/editing/render.js";
import { watermarkProblem } from "../src/editing/watermark.js";
import { mediaDirs } from "../src/media/paths.js";
import { MediaError, parseProbe, type Runner } from "../src/media/probe.js";
import type { RunOptions, RunResult } from "../src/proc/run.js";
import { result } from "./harness.js";

const FILTERS = [
  "Filters:",
  "  T.. = Timeline support",
  "  | = Source or sink filter",
  " .. ass               V->V       Render ASS subtitles onto input video using the libass library.",
  " .S tonemap           V->V       Conversion to/from different dynamic ranges.",
  " .S zscale            V->V       Apply resizing, colorspace and bit depth conversion.",
  " TS aap               AA->A      Apply Affine Projection algorithm to first audio stream.",
].join("\n");

interface ProbeShape {
  seconds?: number;
  width?: number;
  height?: number;
  audio?: boolean;
  transfer?: string;
}

function probeJson({ seconds = 10, width = 1080, height = 1920, audio = true, transfer }: ProbeShape = {}): string {
  return JSON.stringify({
    streams: [
      { codec_type: "video", width, height, duration: String(seconds), ...(transfer ? { color_transfer: transfer } : {}) },
      ...(audio ? [{ codec_type: "audio", duration: String(seconds) }] : []),
    ],
    format: { format_name: "mov,mp4", duration: String(seconds) },
  });
}

const report = (lufs: string): RunResult => result({ stderr: `[Parsed_loudnorm_0 @ 1]\n{\n  "input_i": "${lufs}",\n  "input_tp": "-3.0"\n}\n` });

type Kind = "filters" | "detect" | "measure" | "render" | "probe";

interface Seen {
  kind: Kind;
  args: readonly string[];
  timeoutMs: number;
  cwd: string | undefined;
}

let dir: string;
let source: string;
let seen: Seen[];
let sourceProbe: ProbeShape;
let outputProbe: ProbeShape;
let silences: string;
let loudness: string[];
let filters: string;
let renderResult: RunResult;
let controller: AbortController;
let abortDuringRender: boolean;

const kindOf = (command: string, args: readonly string[]): Kind => {
  if (command === "/bin/ffprobe") return "probe";
  if (args.includes("-filters")) return "filters";
  if (args.some((a) => a.startsWith("silencedetect="))) return "detect";
  return args.at(-1) === "-" ? "measure" : "render";
};

const run: Runner = (command: string, options: RunOptions) => {
  const kind = kindOf(command, options.args);
  seen.push({ kind, args: options.args, timeoutMs: options.timeoutMs, cwd: options.cwd });
  const last = options.args.at(-1) ?? "";
  if (kind === "probe") return Promise.resolve(result({ stdout: probeJson(last.endsWith(".part.mp4") ? outputProbe : sourceProbe) }));
  if (kind === "filters") return Promise.resolve(result({ stdout: filters }));
  if (kind === "detect") return Promise.resolve(result({ stderr: silences }));
  if (kind === "measure") return Promise.resolve(report(loudness.length > 1 ? (loudness.shift() ?? "-14") : (loudness[0] ?? "-14")));
  writeFileSync(last, "clip");
  if (abortDuringRender) {
    controller.abort();
    return Promise.resolve(result({ exitCode: null, aborted: true }));
  }
  return Promise.resolve(renderResult);
};

// A new runner for each test, so the list of filters is not remembered from an earlier one.
let runner: Runner;

const deps = () => ({ run: runner, ffmpeg: "/bin/ffmpeg", ffprobe: "/bin/ffprobe", signal: controller.signal });
const output = (): string => path.join(dir, "edited", "v-1.mp4");
const part = (): string => path.join(dir, "edited", "v-1.part.mp4");
const workDir = (): string => path.join(dir, "work", "v", "edit-1");

let claimed: EditPlan[];

function input(over: Partial<RenderEditInput> = {}, settings: Partial<EditorParams> = {}): RenderEditInput {
  return {
    source,
    settings: { ...DEFAULT_EDITOR, ...settings },
    trim: "normal",
    startAtMs: 0,
    reason: null,
    captions: null,
    notes: [],
    claim: (plan) => {
      claimed.push(plan);
      return { output: output(), workDir: workDir() };
    },
    ...over,
  };
}

const only = (kind: Kind): Seen[] => seen.filter((s) => s.kind === kind);
const argAfter = (s: Seen | undefined, flag: string): string => s?.args[s.args.indexOf(flag) + 1] ?? "";

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "powsy-render-"));
  source = path.join(dir, "source.mp4");
  writeFileSync(source, "original");
  mkdirSync(path.join(dir, "edited"));
  runner = (command, options) => run(command, options);
  seen = [];
  claimed = [];
  sourceProbe = {};
  outputProbe = {};
  silences = "";
  loudness = ["-14"];
  filters = FILTERS;
  renderResult = result();
  controller = new AbortController();
  abortDuringRender = false;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("probing", () => {
  it("reads the colour transfer and each track's length", () => {
    const info = parseProbe(
      JSON.stringify({
        streams: [
          { codec_type: "video", width: 4, height: 4, duration: "9.5", color_transfer: "smpte2084" },
          { codec_type: "audio", tags: { DURATION: "00:01:02.500000000" } },
        ],
        format: { format_name: "matroska,webm", duration: "63" },
      }),
    );
    expect(info).toMatchObject({ durationMs: 63000, videoDurationMs: 9500, audioDurationMs: 62500, colorTransfer: "smpte2084" });
  });

  it("falls back to the file's length, and has no sound length without sound", () => {
    const info = parseProbe(JSON.stringify({ streams: [{ codec_type: "video", duration: "N/A" }], format: { format_name: "webm", duration: "3" } }));
    expect(info).toMatchObject({ videoDurationMs: 3000, audioDurationMs: null, colorTransfer: null });
  });

  it("has a folder for edited clips inside the data folder", () => {
    expect(mediaDirs(dir, "staging").edited).toBe(path.join(dir, "edited"));
  });
});

describe("FFmpeg's filters", () => {
  it("are read once for each program", async () => {
    const own: Runner = (command, options) => run(command, options);
    expect(await ffmpegFeatures(own, "/bin/ffmpeg", controller.signal)).toEqual({ ass: true, zscale: true, tonemap: true });
    await ffmpegFeatures(own, "/bin/ffmpeg", controller.signal);
    expect(only("filters")).toHaveLength(1);
    expect(only("filters")[0]?.args).toEqual(["-hide_banner", "-filters"]);
    filters = "Filters:\n";
    expect(await ffmpegFeatures(own, "/other/ffmpeg", controller.signal)).toEqual({ ass: false, zscale: false, tonemap: false });
  });

  it("are asked for again after a failure", async () => {
    let fail = true;
    const flaky: Runner = () => Promise.resolve(fail ? result({ exitCode: 1, stderr: "broken" }) : result({ stdout: FILTERS }));
    await expect(ffmpegFeatures(flaky, "/bin/ffmpeg", controller.signal)).rejects.toThrow(MediaError);
    fail = false;
    expect((await ffmpegFeatures(flaky, "/bin/ffmpeg", controller.signal)).ass).toBe(true);
  });
});

describe("listening with FFmpeg", () => {
  it("finds the silences within the time limit", async () => {
    silences = "silence_start: 2\nsilence_end: 4.5 | silence_duration: 2.5\n";
    const found = await detectSilences(deps(), { input: source, noiseDb: -35, minDurationSec: 0.6, lengthMs: 100_000 });
    expect(found).toEqual([{ startSec: 2, endSec: 4.5 }]);
    expect(only("detect")[0]?.timeoutMs).toBe(260_000);
    await detectSilences(deps(), { input: source, noiseDb: -35, minDurationSec: 0.6, lengthMs: 3_600_000 });
    expect(only("detect")[1]?.timeoutMs).toBe(900_000);
  });

  const cut = { fps: 30, keeps: [{ from: 0, to: 300 }], sourceFrames: 300 };

  it("measures, then corrects the gain", async () => {
    loudness = ["-30", "-15", "-14.1"];
    const found = await measureLoudness(deps(), { input: source, cut, targetLufs: -14, lengthMs: 10_000 });
    expect(found).toEqual({ gainDb: 17, lufs: -14.1 });
    const graphs = only("measure").map((s) => argAfter(s, "-filter_complex"));
    expect(graphs).toHaveLength(3);
    expect(graphs[0]).not.toContain("volume=");
    expect(graphs[1]).toContain("volume=16.00dB");
    expect(graphs[2]).toContain("volume=17.00dB");
  });

  it("leaves almost silent sound alone", async () => {
    loudness = ["-inf"];
    expect(await measureLoudness(deps(), { input: source, cut, targetLufs: -14, lengthMs: 10_000 })).toBeNull();
    expect(only("measure")).toHaveLength(1);
  });
});

describe("making the edited clip", () => {
  it("plans, measures, renders under a temporary name and renames", async () => {
    silences = "silence_start: 4\nsilence_end: 6\n";
    outputProbe = { seconds: 8.2 };
    const made = await renderEdit(deps(), input({ reason: "Cut less." }));

    expect(seen.map((s) => s.kind)).toEqual(["probe", "filters", "detect", "measure", "measure", "render", "probe"]);
    expect(made.plan).toMatchObject({ mode: "edit", width: 1080, height: 1920, fps: 30, trim: "normal", cutCount: 1, sourceDurationMs: 10_000, captions: null, reason: "Cut less." });
    expect(made.plan.keeps).toHaveLength(2);
    expect(claimed).toEqual([made.plan]);
    expect(made.outputPath).toBe(output());
    expect(made.result).toEqual({ durationMs: 8200, width: 1080, height: 1920, sizeBytes: 4, hasAudio: true, captionsWanted: false, captionsBurned: false, notes: [] });
    const render = only("render")[0];
    expect(render?.args.at(-1)).toBe(part());
    expect(argAfter(render, "-filter_complex")).toContain("volume=0.00dB");
    expect(argAfter(render, "-map_metadata")).toBe("-1");
    expect(render?.timeoutMs).toBe(5 * 60_000 + 120_000);
    expect(existsSync(output())).toBe(true);
    expect(existsSync(part())).toBe(false);
    expect(readFileSync(source, "utf8")).toBe("original");
  });

  it("caps the render time at an hour", async () => {
    sourceProbe = { seconds: 1000 };
    outputProbe = { seconds: 1000 };
    await renderEdit(deps(), input({}, { trimSilence: { ...DEFAULT_EDITOR.trimSilence, enabled: false } }));
    expect(only("render")[0]?.timeoutMs).toBe(3_600_000);
    expect(only("detect")).toHaveLength(0);
    expect(claimed[0]).toMatchObject({ trim: "off", cutCount: 0 });
  });

  it("writes a silent clip for a source with no sound", async () => {
    sourceProbe = { audio: false };
    outputProbe = { audio: false };
    const made = await renderEdit(deps(), input({ captions: { lines: [{ startSec: 1, endSec: 2, text: "Hi" }] } }));
    expect(only("detect")).toHaveLength(0);
    expect(only("measure")).toHaveLength(0);
    expect(only("render")[0]?.args).toContain("-an");
    expect(made.result).toMatchObject({ hasAudio: false, captionsWanted: false, captionsBurned: false, notes: [] });
  });

  it("notes silent sound and an HDR clip it cannot convert", async () => {
    sourceProbe = { transfer: "arib-std-b67" };
    loudness = ["-91"];
    filters = "Filters:\n";
    const made = await renderEdit(deps(), input({ notes: ["From the caller."] }));
    expect(made.result.notes).toEqual([
      "This HDR clip may look washed out: this FFmpeg has no HDR filters.",
      "This clip is almost silent, so its loudness was left alone.",
      "From the caller.",
    ]);
    const graph = argAfter(only("render")[0], "-filter_complex");
    expect(graph).not.toContain("zscale");
    expect(graph).not.toContain("volume=");
  });

  it("converts an HDR clip when FFmpeg can", async () => {
    sourceProbe = { transfer: "smpte2084" };
    const made = await renderEdit(deps(), input());
    expect(argAfter(only("render")[0], "-filter_complex")).toContain("tonemap=hable");
    expect(made.result.notes).toEqual([]);
  });

  const lines = [{ startSec: 1, endSec: 2.5, text: "Sulit ito" }];

  it("draws captions from a file in the work folder", async () => {
    const made = await renderEdit(deps(), input({ captions: { lines } }, { burnCaptions: { enabled: true, stylePreset: "bold" } }));
    const render = only("render")[0];
    expect(render?.cwd).toBe(workDir());
    expect(argAfter(render, "-filter_complex")).toContain("ass=captions.ass");
    expect(readFileSync(path.join(workDir(), "captions.ass"), "utf8")).toContain("Sulit ito");
    expect(made.plan.captions).toBe("bold");
    expect(made.result).toMatchObject({ captionsWanted: true, captionsBurned: true });
  });

  it("goes on without captions and says why", async () => {
    filters = "Filters:\n";
    const noFilter = await renderEdit(deps(), input({ captions: { lines } }));
    expect(noFilter.result).toMatchObject({ captionsWanted: true, captionsBurned: false, notes: ["Captions were left out: this FFmpeg can't draw text."] });
    expect(noFilter.plan.captions).toBeNull();

    rmSync(output());
    const nobody = await renderEdit(deps(), input({ captions: { lines: [] } }));
    expect(nobody.result).toMatchObject({ captionsWanted: false, captionsBurned: false, notes: ["Captions were left out: nobody speaks in this clip."] });

    rmSync(output());
    const none = await renderEdit(deps(), input({ captions: { lines: null }, notes: ["Captions were left out: Gemini isn't ready."] }));
    expect(none.result).toMatchObject({ captionsWanted: true, captionsBurned: false, notes: ["Captions were left out: Gemini isn't ready."] });
  });

  it("draws the watermark from a second input", async () => {
    const mark = path.join(dir, "mark.png");
    writeFileSync(mark, "png");
    await renderEdit(deps(), input({}, { watermarkPath: mark }));
    const render = only("render")[0];
    expect(render?.args.filter((a) => a === "-i")).toHaveLength(2);
    expect(render?.args).toContain(mark);
  });

  it("refuses a watermark that is not there before running anything", async () => {
    const mark = path.join(dir, "gone.png");
    await expect(renderEdit(deps(), input({}, { watermarkPath: mark }))).rejects.toThrow(`The watermark image was not found: ${mark}.`);
    expect(seen).toHaveLength(0);
  });

  const failsAndCleansUp = async (message: string | RegExp): Promise<void> => {
    await expect(renderEdit(deps(), input())).rejects.toThrow(message);
    expect(existsSync(part())).toBe(false);
    expect(existsSync(output())).toBe(false);
  };

  it("removes the half-made file when FFmpeg fails, and keeps the message short", async () => {
    renderResult = result({ exitCode: 1, stderr: `${"x".repeat(1000)}Invalid argument` });
    const error = await renderEdit(deps(), input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).message).toBe(`FFmpeg could not make the edited clip: ${"x".repeat(284)}Invalid argument`);
    expect(existsSync(part())).toBe(false);
  });

  it("says when the disk is full", async () => {
    renderResult = result({ exitCode: 1, stderr: "av_interleaved_write_frame(): No space left on device\nConversion failed!" });
    await failsAndCleansUp("The disk is full, so the edited clip could not be saved.");
  });

  it("removes the half-made file on a time out", async () => {
    renderResult = result({ exitCode: null, timedOut: true });
    await failsAndCleansUp("FFmpeg took too long to make the edited clip.");
  });

  it("removes the half-made file when the run is stopped", async () => {
    abortDuringRender = true;
    await failsAndCleansUp("The edit was stopped.");
  });

  it.each([
    ["a wrong length", { seconds: 9.7 }, /length/],
    ["a wrong size", { width: 720 }, /size/],
    ["no sound", { audio: false }, /sound/],
  ])("refuses a clip with %s", async (_name, probe, message) => {
    outputProbe = probe;
    await failsAndCleansUp(message);
  });

  it("allows a quarter of a second of difference in length", async () => {
    outputProbe = { seconds: 9.75 };
    await expect(renderEdit(deps(), input())).resolves.toBeDefined();
  });

  it("never writes over a clip that is already there", async () => {
    writeFileSync(output(), "earlier");
    await expect(renderEdit(deps(), input())).rejects.toThrow(/already/);
    expect(readFileSync(output(), "utf8")).toBe("earlier");
    expect(only("render")).toHaveLength(0);
  });
});

describe("the watermark path", () => {
  const NOT_LOCAL = "The watermark must be a file on this computer. Fix it in Video Editor settings.";

  it.each(["https://example.com/a.png", "file:///C:/a.png", "concat:a.png", "\\\\server\\share\\a.png", "//server/share/a.png", "marks/a.png"])("refuses %s", async (value) => {
    expect(await watermarkProblem(value)).toBe(NOT_LOCAL);
  });

  it("wants an existing file", async () => {
    const mark = path.join(dir, "mark.png");
    const missing = `The watermark image was not found: ${mark}. Fix it in Video Editor settings.`;
    expect(await watermarkProblem(mark)).toBe(missing);
    mkdirSync(mark);
    expect(await watermarkProblem(mark)).toBe(missing);
    rmSync(mark, { recursive: true });
    writeFileSync(mark, "png");
    expect(await watermarkProblem(mark)).toBeNull();
  });
});
