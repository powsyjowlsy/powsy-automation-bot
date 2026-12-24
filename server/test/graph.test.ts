import { describe, expect, it } from "vitest";
import { audioGraph, detectArgs, isHdr, lengthArgs, measureArgs, renderArgs, selectExpression, videoGraph, type VideoGraphInput } from "../src/editing/graph.js";

const BASE: VideoGraphInput = {
  width: 1080,
  height: 1920,
  fps: 30,
  sourceWidth: 1080,
  sourceHeight: 1920,
  pixelShape: 1,
  keeps: [{ from: 0, to: 300 }],
  sourceFrames: 300,
  toneMap: false,
  watermark: false,
  captions: false,
};
const CUTS = [
  { from: 0, to: 154 },
  { from: 222, to: 300 },
];
const FILL = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1";
const FIT =
  "split[a][b];[a]scale=136:240:force_original_aspect_ratio=increase,crop=136:240,gblur=sigma=6,scale=1080:1920,setsar=1[bg];" +
  "[b]scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2";

describe("picture graph", () => {
  it("fills the frame when the shape matches within 1%", () => {
    expect(videoGraph(BASE)).toBe(`[0:v:0]fps=30:start_time=0,setpts=N/30/TB,${FILL},format=yuv420p[v]`);
    expect(videoGraph({ ...BASE, sourceWidth: 1088 })).toContain(FILL);
    expect(videoGraph({ ...BASE, sourceWidth: 1100 })).toContain("gblur");
  });

  it("shows another shape whole over a blurred copy", () => {
    expect(videoGraph({ ...BASE, sourceWidth: 1280, sourceHeight: 720 })).toBe(`[0:v:0]fps=30:start_time=0,setpts=N/30/TB,${FIT},format=yuv420p[v]`);
    expect(videoGraph({ ...BASE, sourceWidth: null, sourceHeight: null })).toContain(FIT);
  });

  it("widens pixels that are not square before it fits the picture", () => {
    const camcorder = { ...BASE, sourceWidth: 1440, sourceHeight: 1080, pixelShape: 4 / 3 };
    expect(videoGraph(camcorder)).toBe(`[0:v:0]fps=30:start_time=0,setpts=N/30/TB,scale=trunc(iw*sar/2)*2:ih,setsar=1,${FIT},format=yuv420p[v]`);
    // 1440 x 1080 with these pixels is shown as 16:9, so it fills a 16:9 output.
    expect(videoGraph({ ...camcorder, width: 1920, height: 1080 })).not.toContain("gblur");
  });

  it("selects the kept frames when there are cuts", () => {
    expect(selectExpression(CUTS)).toBe("between(n,0,153)+between(n,222,299)");
    expect(videoGraph({ ...BASE, keeps: CUTS })).toBe(`[0:v:0]fps=30:start_time=0,select='between(n,0,153)+between(n,222,299)',setpts=N/30/TB,${FILL},format=yuv420p[v]`);
  });

  it("selects when the other track runs longer than the edit", () => {
    expect(videoGraph({ ...BASE, sourceFrames: 330 })).toContain("select='between(n,0,299)'");
  });

  it("converts HDR before anything else", () => {
    expect(videoGraph({ ...BASE, toneMap: true })).toBe(
      "[0:v:0]zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p," +
        `fps=30:start_time=0,setpts=N/30/TB,${FILL},format=yuv420p[v]`,
    );
    expect([isHdr("arib-std-b67"), isHdr("smpte2084"), isHdr("bt709"), isHdr(null)]).toEqual([true, true, false, false]);
  });

  it("draws the watermark, then the captions", () => {
    expect(videoGraph({ ...BASE, watermark: true, captions: true })).toBe(
      `[0:v:0]fps=30:start_time=0,setpts=N/30/TB,${FILL}[m];[1:v]scale=194:-2[w];[m][w]overlay=W-w-54:154,ass=captions.ass:fontsdir=fonts,format=yuv420p[v]`,
    );
    expect(videoGraph({ ...BASE, captions: true })).toBe(`[0:v:0]fps=30:start_time=0,setpts=N/30/TB,${FILL},ass=captions.ass:fontsdir=fonts,format=yuv420p[v]`);
  });
});

describe("sound graph", () => {
  const whole = { fps: 30, keeps: BASE.keeps, sourceFrames: 300 } as const;

  it("makes one audio block per video frame and selects with the same frames", () => {
    expect(audioGraph(whole, null)).toBe("[0:a:0]aresample=48000:async=1:first_pts=0,apad=whole_len=480000,asetnsamples=n=1600:p=1,asetpts=N/SR/TB[a]");
    expect(audioGraph({ ...whole, fps: 60, keeps: CUTS, sourceFrames: 600 }, "volume=2.00dB")).toBe(
      "[0:a:0]aresample=48000:async=1:first_pts=0,apad=whole_len=480000,asetnsamples=n=800:p=1,aselect='between(n,0,153)+between(n,222,299)',asetpts=N/SR/TB,volume=2.00dB[a]",
    );
  });

  it("fills sound up with silence to the end of the longer track, before anything is cut", () => {
    expect(audioGraph({ ...whole, sourceFrames: 330 }, null)).toContain("first_pts=0,apad=whole_len=528000,asetnsamples=n=1600:p=1,aselect='between(n,0,299)'");
  });
});

describe("FFmpeg arguments", () => {
  it("detects silences", () => {
    expect(detectArgs("/in/a b.mp4", -35, 0.6)).toEqual(["-nostdin", "-hide_banner", "-nostats", "-i", "/in/a b.mp4", "-vn", "-af", "silencedetect=noise=-35dB:d=0.3", "-f", "null", "-"]);
    expect(detectArgs("in.mp4", -40, 0.2)).toContain("silencedetect=noise=-40dB:d=0.2");
  });

  it("reads one track to its end to find its length", () => {
    expect(lengthArgs("in.webm", "v").join(" ")).toBe("-nostdin -hide_banner -nostats -progress pipe:1 -i in.webm -map 0:v:0 -c copy -f null -");
    expect(lengthArgs("in.webm", "a")).toContain("0:a:0");
  });

  it("measures the sound without writing a file", () => {
    expect(measureArgs("in.mp4", "G")).toEqual(["-nostdin", "-hide_banner", "-nostats", "-i", "in.mp4", "-filter_complex", "G", "-map", "[a]", "-f", "null", "-"]);
  });

  it("renders with sound and a watermark, keeping paths out of the graph", () => {
    const graph = `${videoGraph({ ...BASE, watermark: true })};${audioGraph({ fps: 30, keeps: BASE.keeps, sourceFrames: 300 }, null)}`;
    const args = renderArgs({ input: "/in/a.mp4", watermarkPath: "/in/mark.png", graph, hasAudio: true, fps: 30, output: "/out/x.part.mp4" });
    expect(args.join(" ")).toBe(
      `-nostdin -hide_banner -nostats -y -i /in/a.mp4 -i /in/mark.png -filter_complex ${graph} -map [v] -map [a] -map_metadata -1 -map_chapters -1 ` +
        "-c:v libx264 -preset veryfast -crf 20 -r 30 -c:a aac -b:a 160k -ar 48000 -movflags +faststart -f mp4 /out/x.part.mp4",
    );
    expect(graph).not.toMatch(/\/in\/|\/out\/|mark\.png|a\.mp4/);
  });

  it("renders a silent clip", () => {
    const args = renderArgs({ input: "a.mp4", watermarkPath: null, graph: "G", hasAudio: false, fps: 60, output: "o.mp4" });
    expect(args).toContain("-an");
    expect(args).not.toContain("[a]");
    expect(args).not.toContain("aac");
    expect(args.filter((a) => a === "-i")).toHaveLength(1);
  });
});
