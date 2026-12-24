import type { FontEntry } from "../src/fonts/catalog.js";
import type { CaptionFonts, LoadedFont } from "../src/fonts/store.js";

/** A font with easy numbers: capitals are 0.7 of the size, every character is `width` capitals wide. */
export function fakeFont(name: string, { bold = true, width = 1, lacks = "" }: { bold?: boolean; width?: number; lacks?: string } = {}): LoadedFont {
  const entry: FontEntry = { id: name.toLowerCase(), name, file: `${name}.ttf`, family: name, bold, bytes: 4, sha256: "", licence: `${name}-OFL.txt`, folder: null };
  const has = (codePoint: number): boolean => codePoint < 0x3000 && !lacks.includes(String.fromCodePoint(codePoint));
  return { entry, data: Buffer.from("font"), metrics: { ascent: 1, descent: 0.4, capHeight: 0.7, advance: (c) => (has(c) ? width * 0.7 : null) } };
}

export function fakeFonts(main: LoadedFont = fakeFont("Main"), note: string | null = null): CaptionFonts {
  return { main, spare: main.entry.name === "Spare" ? main : fakeFont("Spare"), note };
}
