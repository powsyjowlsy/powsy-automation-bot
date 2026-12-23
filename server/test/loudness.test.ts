import { describe, expect, it } from "vitest";
import { clampGain, correctGain, gainChain, isAlmostSilent, loudnessNote, measureFilter, parseLoudness, SILENT_NOTE } from "../src/editing/loudness.js";

const report = (i: string): string => `[Parsed_loudnorm_3 @ 000001] \n{\n\t"input_i" : "${i}",\n\t"input_tp" : "-4.00",\n\t"target_offset" : "0.30"\n}\n`;

describe("reading the loudness", () => {
  it("takes the last report after other log lines", () => {
    const stderr = `ffmpeg version 9.1\n  Stream #0:0 {und}\n${report("-31.20")}size=N/A time=00:00:20\n${report("-23.05")}[out#0] done\n`;
    expect(parseLoudness(stderr)).toBe(-23.05);
  });

  it("reads -inf, and gives null without a report", () => {
    expect(parseLoudness(report("-inf"))).toBe(-Infinity);
    expect(parseLoudness("nothing here")).toBeNull();
    expect(parseLoudness(report("loud"))).toBeNull();
    expect(parseLoudness("{ not json }")).toBeNull();
  });

  it("treats -inf and anything under -70 as almost silent", () => {
    expect([isAlmostSilent(-Infinity), isAlmostSilent(-70.1), isAlmostSilent(-70), isAlmostSilent(-31)]).toEqual([true, true, false, false]);
    expect(SILENT_NOTE).toBe("This clip is almost silent, so its loudness was left alone.");
  });
});

describe("the gain chain", () => {
  it("builds the filters", () => {
    expect(measureFilter(-14)).toBe("loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json");
    expect(gainChain(17.2)).toBe("volume=17.20dB,aresample=192000,alimiter=limit=0.794:attack=5:release=50:level=false,aresample=48000");
  });

  it("limits the gain", () => {
    expect([clampGain(45), clampGain(-45), clampGain(12.5)]).toEqual([30, -30, 12.5]);
  });
});

describe("correcting the gain", () => {
  it("stops within 0.5 LU", () => {
    expect(correctGain(-14, [{ gain: 17, lufs: -14.4 }])).toEqual({ done: true, gain: 17, lufs: -14.4 });
  });

  it("adds the difference and measures again", () => {
    expect(correctGain(-14, [{ gain: 17, lufs: -16 }])).toEqual({ done: false, gain: 19 });
    expect(correctGain(-14, [{ gain: 29, lufs: -18 }])).toEqual({ done: false, gain: 30 });
  });

  it("stops after three measurements and uses the closest", () => {
    const tries = [
      { gain: 17, lufs: -17 },
      { gain: 20, lufs: -15.2 },
      { gain: 21.2, lufs: -12 },
    ];
    expect(correctGain(-14, tries)).toEqual({ done: true, gain: 20, lufs: -15.2 });
  });

  it("stops when the gain cannot move", () => {
    expect(correctGain(-14, [{ gain: 30, lufs: -20 }])).toEqual({ done: true, gain: 30, lufs: -20 });
  });

  it("notes an end more than 1.5 LU off", () => {
    expect(loudnessNote(-14, -15.5)).toBeNull();
    expect(loudnessNote(-14, -17.34)).toBe("The loudness ended at -17.3 LUFS; the target is -14.");
  });
});
