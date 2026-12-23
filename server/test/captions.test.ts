import { describe, expect, it } from "vitest";
import { buildAss, cleanLines, mapLines, snapLines, type SpeechLine } from "../src/editing/captions.js";
import type { Silence } from "../src/editing/cuts.js";

const line = (startSec: number, endSec: number, text = "hello"): SpeechLine => ({ startSec, endSec, text });

const LINES = [line(0.1, 1.05), line(1.25, 2.45), line(2.5, 3.6), line(5, 7.5), line(8.9, 11.45), line(14, 16.55), line(17.9, 19.95)];
const SILENCES: Silence[] = [
  { startSec: 1.037, endSec: 1.48 },
  { startSec: 3.437, endSec: 5.545 },
  { startSec: 7.487, endSec: 9.099 },
  { startSec: 10.99, endSec: 14.442 },
  { startSec: 16.509, endSec: 18.319 },
  { startSec: 19.76, endSec: 20.592 },
];

describe("cleaning the lines", () => {
  it("drops the unusable ones and sorts the rest", () => {
    const out = cleanLines([line(4, 5, "b"), line(1, 2, "  "), line(3, 3, "x"), line(11, 12, "late"), line(1, 2, " a ")], 10);
    expect(out).toEqual([line(1, 2, "a"), line(4, 5, "b")]);
  });

  it("cuts long text on a word and keeps at most 400 lines", () => {
    const [long] = cleanLines([line(0, 1, "word ".repeat(40))], 10);
    expect(long?.text).toBe("word ".repeat(24).trim());
    expect(cleanLines([line(0, 1, "x".repeat(150))], 10)[0]?.text).toHaveLength(120);
    expect(cleanLines(Array.from({ length: 500 }, (_, i) => line(i, i + 0.5)), 1000)).toHaveLength(400);
  });
});

describe("snapping to the speech", () => {
  it("puts the measured lines within 0.1 s of their speech", () => {
    const out = snapLines(LINES, SILENCES, 20.592);
    const expected = [0.1, 1.48, 2.5, 5.55, 9.1, 14.44, 18.32];
    expect(out).toHaveLength(expected.length);
    for (const [i, l] of out.entries()) expect(Math.abs(l.startSec - (expected[i] ?? NaN))).toBeLessThanOrEqual(0.1);
    expect(out[0]?.endSec).toBe(1.037);
  });

  it("leaves a line that sits wholly inside one silence", () => {
    expect(snapLines([line(4, 5)], SILENCES, 20.592)).toEqual([line(4, 5)]);
  });

  it("reads a silence without an end as running to the end", () => {
    expect(snapLines([line(1, 9)], [{ startSec: 8, endSec: null }], 10)).toEqual([line(1, 8)]);
  });
});

describe("mapping through the cuts", () => {
  const keeps = [
    { from: 0, to: 150 },
    { from: 300, to: 600 },
  ];

  it("moves times, drops slivers and stops overlaps", () => {
    const out = mapLines([line(1, 2, "a"), line(1.8, 3, "b"), line(6, 9, "cut away"), line(4.9, 10.1, "sliver"), line(11, 12, "c")], keeps, 30);
    expect(out).toEqual([
      { startMs: 1000, endMs: 1800, text: "a" },
      { startMs: 1800, endMs: 3000, text: "b" },
      { startMs: 6000, endMs: 7000, text: "c" },
    ]);
  });
});

describe("the caption file", () => {
  const lines = [{ startMs: 100, endMs: 61_234, text: "Kumusta ñ" }];
  const style = (ass: string): string => ass.split("\n").find((l) => l.startsWith("Style:")) ?? "";

  it("has the sizes and margins of a tall output", () => {
    const ass = buildAss({ width: 1080, height: 1920, style: "clean", lines });
    expect(ass).toContain("PlayResX: 1080\nPlayResY: 1920\nWrapStyle: 0\nScaledBorderAndShadow: yes");
    expect(style(ass)).toBe("Style: Default,Arial,72,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,3,1,2,90,90,422,1");
    expect(ass).toContain("Dialogue: 0,0:00:00.10,0:01:01.23,Default,,0,0,0,,Kumusta ñ");
  });

  it("has the other styles, scaled to the short side", () => {
    expect(style(buildAss({ width: 1920, height: 1080, style: "bold", lines }))).toBe(
      "Style: Default,Arial,88,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,7,0,2,159,159,86,1",
    );
    expect(style(buildAss({ width: 720, height: 1280, style: "boxed", lines }))).toBe(
      "Style: Default,Arial,43,&H00FFFFFF,&H00FFFFFF,&H60000000,&H60000000,-1,0,0,0,100,100,0,0,3,9.33,0,2,60,60,282,1",
    );
  });

  it("draws braces, backslashes and line breaks as plain text", () => {
    const text = "{\\b1}hi\\Nthere\r\nnext\nlast ñ";
    const ass = buildAss({ width: 1080, height: 1920, style: "clean", lines: [{ startMs: 0, endMs: 1000, text }] });
    expect(ass.split("\n").filter((l) => l.startsWith("Dialogue:"))).toEqual(["Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,(/b1)hi/Nthere next last ñ"]);
  });
});
