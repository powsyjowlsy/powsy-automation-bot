import { cpSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FONTS } from "../../server/src/fonts/catalog.ts";
import { builtInFonts, checkFonts, copyFonts } from "../lib/fonts.mjs";
import { listFiles } from "../lib/stage.mjs";
import { folder } from "./helpers.mjs";

const REAL = fileURLToPath(new globalThis.URL("../../server/fonts", import.meta.url));

/** The repo's own fonts, in a folder that a test may change. */
function copyOfReal() {
  const dir = path.join(folder(), "fonts");
  cpSync(REAL, dir, { recursive: true });
  return dir;
}

describe("the caption fonts in the package", () => {
  it("are the five that come with the app, with the licence of every font it knows", () => {
    const to = path.join(folder(), "fonts");
    copyFonts(REAL, to, FONTS);
    const licences = FONTS.map((font) => `licences/${font.licence}`);
    expect(listFiles(to)).toEqual(["Anton-Regular.ttf", "BebasNeue-Regular.ttf", "Inter-Bold.ttf", "Montserrat-Bold.ttf", "Poppins-Bold.ttf", ...licences].sort());
    expect(() => checkFonts(to, FONTS)).not.toThrow();
  });

  it("leaves out a font that is only for download", () => {
    const from = copyOfReal();
    writeFileSync(path.join(from, "Kanit-Bold.ttf"), "x");
    const to = path.join(folder(), "fonts");
    copyFonts(from, to, FONTS);
    expect(listFiles(to)).not.toContain("Kanit-Bold.ttf");
  });

  it.each(builtInFonts(FONTS).flatMap((font) => [font.file, `licences/${font.licence}`]))("stops when %s is missing", (name) => {
    const dir = copyOfReal();
    rmSync(path.join(dir, name));
    expect(() => checkFonts(dir, FONTS)).toThrow(`${name} is missing`);
    expect(() => copyFonts(dir, path.join(folder(), "fonts"), FONTS)).toThrow(`${name} is missing`);
  });

  it("stops on a changed font, an empty licence or an empty list", () => {
    const dir = copyOfReal();
    writeFileSync(path.join(dir, "Anton-Regular.ttf"), "x");
    writeFileSync(path.join(dir, "licences", "Kanit-OFL.txt"), "");
    expect(() => checkFonts(dir, FONTS)).toThrow(/Anton-Regular\.ttf is not the file.*Kanit-OFL\.txt is not a font licence/);
    expect(() => checkFonts(dir, [])).toThrow(/no font/);
  });
});
