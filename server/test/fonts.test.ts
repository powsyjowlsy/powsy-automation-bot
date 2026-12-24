import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_EDITOR, FontIdSchema } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRepoRoot } from "../src/config.js";
import { DEFAULT_FONT_ID, FONTS } from "../src/fonts/catalog.js";
import { FontStore } from "../src/fonts/store.js";
import { FontFileError, readFont } from "../src/fonts/truetype.js";

const shipped = path.join(defaultRepoRoot(), "server", "fonts");
const builtIn = FONTS.filter((f) => f.folder === null);

describe("the font list", () => {
  it("has ids the settings accept, each once, and the default the settings start with", () => {
    for (const { id } of FONTS) expect(FontIdSchema.safeParse(id).success).toBe(true);
    expect(new Set(FONTS.map((f) => f.id)).size).toBe(FONTS.length);
    expect(DEFAULT_EDITOR.burnCaptions.font).toBe(DEFAULT_FONT_ID);
  });

  it("comes with the licence of every font", () => {
    for (const { licence } of FONTS) expect(readFileSync(path.join(shipped, "licences", licence), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });

  it.each(builtIn)("$name comes with the app and can be read", async ({ id, bytes }) => {
    const font = await new FontStore({ builtIn: shipped, downloaded: shipped }).load(id);
    expect(font?.data).toHaveLength(bytes);
    for (const character of "AZaz09ñÑáéíóú.,!?") expect(font?.metrics.advance(character.codePointAt(0) ?? 0)).toBeGreaterThan(0);
  });
});

describe("reading a font file", () => {
  it("gives the widths and heights that are in it", () => {
    const font = readFont(readFileSync(path.join(shipped, "Montserrat-Bold.ttf")));
    expect(font).toMatchObject({ ascent: 1.109, descent: 0.453, capHeight: 0.7 });
    expect(font.advance(0x20b1)).toBeGreaterThan(0.5);
    expect(font.advance(0x4e00)).toBeNull();
    expect(readFont(readFileSync(path.join(shipped, "BebasNeue-Regular.ttf"))).advance(0x20b1)).toBeNull();
  });

  it("refuses a cut-off file", () => {
    const whole = readFileSync(path.join(shipped, "Montserrat-Bold.ttf"));
    for (const part of [whole.subarray(0, 5), whole.subarray(0, 400)]) expect(() => readFont(part)).toThrow(FontFileError);
  });
});

describe("choosing the fonts for a clip", () => {
  let dir: string;
  let store: FontStore;
  const own = (): string => path.join(dir, "own");

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-fonts-"));
    mkdirSync(own());
    copyFileSync(path.join(shipped, "Montserrat-Bold.ttf"), path.join(own(), "Montserrat-Bold.ttf"));
    store = new FontStore({ builtIn: own(), downloaded: path.join(dir, "none") });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("uses Montserrat and says so when the font is not here, damaged or unknown", async () => {
    writeFileSync(path.join(own(), "Inter-Bold.ttf"), "not the real file");
    const used = async (id: string): Promise<[string | undefined, string | null | undefined]> => {
      const fonts = await store.forCaptions(id);
      return [fonts?.main.entry.id, fonts?.note];
    };
    expect(await used("montserrat")).toEqual(["montserrat", null]);
    expect(await used("lato")).toEqual(["montserrat", "The caption font Lato is not on this computer, so Montserrat was used."]);
    expect(await used("inter")).toEqual(["montserrat", "The caption font Inter is not on this computer, so Montserrat was used."]);
    expect(await used("some-new-font")).toEqual(["montserrat", "The chosen caption font is not known to this version, so Montserrat was used."]);
  });

  it("gives nothing when Montserrat itself is gone", async () => {
    rmSync(path.join(own(), "Montserrat-Bold.ttf"));
    expect(await store.forCaptions("montserrat")).toBeNull();
  });
});
