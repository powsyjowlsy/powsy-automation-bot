import type { CaptionAnimation, CaptionStyle } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { buildAss, type AssInput } from "../src/editing/ass.js";
import { breakLines, layoutCaption } from "../src/editing/captionLayout.js";
import { fakeFont, fakeFonts } from "./fakeFonts.js";

const LOOK: AssInput["look"] = { stylePreset: "clean", size: "medium", position: "low", animation: "none" };

function ass(over: Partial<AssInput["look"]> = {}, rest: Partial<Omit<AssInput, "look">> = {}): string {
  return buildAss({ width: 1080, height: 1920, look: { ...LOOK, ...over }, fonts: fakeFonts(), lines: [{ startMs: 100, endMs: 61_234, text: "Kumusta" }], ...rest });
}

const events = (file: string): string[] => file.split("\n").filter((l) => l.startsWith("Dialogue:"));
/** What is written on the screen, without the tags. */
const words = (file: string, layer = 1): string[] => events(file).filter((l) => l.startsWith(`Dialogue: ${layer},`)).map((l) => (l.split(",,0,0,0,,")[1] ?? "").replace(/\{[^}]*\}/g, ""));
const long = "one two three four five six seven eight nine ten eleven twelve";

describe("breaking lines", () => {
  const widthOf = (text: string): number => text.length;

  it("uses the fewest lines, evenly filled", () => {
    expect(breakLines("aaa bbb ccc ddd", 11, widthOf)).toEqual(["aaa bbb", "ccc ddd"]);
    expect(breakLines("aaa bbb", 11, widthOf)).toEqual(["aaa bbb"]);
    expect(breakLines("  ", 11, widthOf)).toEqual([]);
  });

  it("cuts a word that is wider than a line, but never through a letter with its accent", () => {
    expect(breakLines("abcdefgh ij", 5, widthOf)).toEqual(["abcde", "fgh", "ij"]);
    expect(breakLines("aan\u0303b", 3, widthOf)).toEqual(["aa", "n\u0303b"]);
  });

  it("draws a long caption smaller until it takes 4 lines, and not below 60%", () => {
    const text = Array.from({ length: 24 }, () => "word").join(" ");
    const shrunk = layoutCaption(text, fakeFonts(), 40, 1000);
    expect(shrunk.lines.length).toBeLessThanOrEqual(4);
    expect(shrunk.capPx).toBeLessThan(40);
    expect(layoutCaption(text, fakeFonts(), 40, 300).capPx).toBeCloseTo(24);
  });

  it("borrows only the characters the font lacks", () => {
    const fonts = fakeFonts(fakeFont("Main", { lacks: "₱" }));
    const [line] = layoutCaption("₱99 lang", fonts, 40, 1000).lines;
    expect(line?.runs.map((r) => [r.font.entry.name, r.text])).toEqual([["Spare", "₱"], ["Main", "99 lang"]]);
    // A character that neither has doesn't switch fonts.
    expect(layoutCaption("a漢b", fonts, 40, 1000).lines[0]?.runs).toHaveLength(1);
  });
});

describe("the caption file", () => {
  it("draws the outline first and the letters over it, at the same place and time", () => {
    const file = ass();
    expect(file).toContain("PlayResX: 1080\nPlayResY: 1920\nLayoutResX: 1080\nLayoutResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes");
    expect(file).toContain("Style: Default,Main,92,&H00FFFFFF,");
    // The text ends 422 px above the bottom edge. Its box reaches 65.71 above and 26.29 below the baseline.
    expect(events(file)).toEqual([
      "Dialogue: 0,0:00:00.10,0:01:01.23,Default,,0,0,0,,{\\an5\\pos(540,1464.49)\\1c&H000000&\\3c&H000000&\\bord3\\4c&H000000&\\shad1}{\\fnMain\\b1\\fs92}Kumusta",
      "Dialogue: 1,0:00:00.10,0:01:01.23,Default,,0,0,0,,{\\an5\\pos(540,1464.49)}{\\fnMain\\b1\\fs92}Kumusta",
    ]);
  });

  it.each<[CaptionStyle, string, string]>([
    ["clean", "FFFFFF", "\\bord3\\"],
    ["bold", "FFFFFF", "\\bord7\\"],
    ["boxed", "FFFFFF", "\\1c&H000000&\\1a&H60&\\p1"],
    ["yellow", "1FDCFF", "\\bord6\\"],
    ["card", "1A1414", "\\1c&HFFFFFF&\\1a&H00&\\p1"],
    ["soft", "FFFFFF", "\\blur7"],
  ])("draws %s", (stylePreset, colour, behind) => {
    const file = ass({ stylePreset });
    expect(file).toContain(`,&H00${colour},`);
    expect(events(file)[0]).toContain(behind);
    expect(events(file)[1]).not.toContain("\\bord");
  });

  it("puts one box behind all lines, so it has no darker bands", () => {
    const file = ass({ stylePreset: "boxed" }, { lines: [{ startMs: 0, endMs: 1000, text: long }] });
    expect(events(file).filter((l) => l.includes("\\p1"))).toHaveLength(1);
    expect(words(file).length).toBeGreaterThan(1);
  });

  it("scales with the size, the picture and the position", () => {
    const size = (file: string): number => Number(/\\fs([\d.]+)/.exec(file)?.[1]);
    const y = (file: string): number => Number(/\\pos\([\d.]+,([\d.]+)\)/.exec(file)?.[1]);
    expect([size(ass({ size: "small" })), size(ass({ size: "large" }))]).toEqual([73.6, 115]);
    expect(size(ass({}, { width: 540, height: 960 }))).toBe(46);
    expect(y(ass({ position: "middle" }))).toBeLessThan(1000);
    // A wide clip has no platform text to keep clear of.
    expect(y(ass({}, { width: 1920, height: 1080 }))).toBeGreaterThan(900);
  });

  it("never asks for bold from a font that has none", () => {
    const fonts = fakeFonts(fakeFont("Main", { bold: false, lacks: "₱" }));
    const file = ass({}, { fonts, lines: [{ startMs: 0, endMs: 1000, text: "a ₱5" }] });
    expect(events(file)[1]).toContain("{\\fnMain\\b0\\fs92}a {\\fnSpare\\b1\\fs92}₱{\\fnMain\\b0\\fs92}5");
    expect(file).toMatch(/Style: Default,Main,92,.*?,.*?,.*?,.*?,0,/);
  });

  it.each<CaptionAnimation>(["fade", "pop", "slide"])("breaks lines for %s where it breaks them without", (animation) => {
    const lines = [{ startMs: 0, endMs: 2000, text: long }];
    expect(words(ass({ animation }, { lines }))).toEqual(words(ass({}, { lines })));
  });

  it("fits an animation into a line of 0.3 s", () => {
    const lines = [{ startMs: 0, endMs: 300, text: "Hi" }];
    expect(ass({ animation: "fade" }, { lines })).toContain("\\fad(75,75)");
    expect(ass({ animation: "pop" }, { lines })).toMatch(/\\move\([\d.,]+,0,75\)\\fad\(38,0\)\\fscx80\\fscy80\\t\(0,75,\\fscx100\\fscy100\)/);
    expect(ass({ animation: "slide" }, { lines })).toMatch(/\\move\([\d.,]+,0,75\)\\fad\(75,0\)\}/);
    expect(ass({ animation: "fade" })).toContain("\\fad(180,180)");
  });

  it("draws braces, backslashes and line breaks as plain text, and joins accents to their letters", () => {
    const text = "{\\b1}hi\\Nthere\r\nnext\nlast n\u0303";
    expect(words(ass({}, { lines: [{ startMs: 0, endMs: 1000, text }] })).join(" ")).toBe("(/b1)hi/Nthere next last \u00f1");
  });
});
