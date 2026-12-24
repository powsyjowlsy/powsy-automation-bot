// The caption fonts that come with the app, and the licence texts of every font it can download.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Fonts without a folder at Google Fonts come with the app. `fonts` is the list in server/src/fonts/catalog.ts. */
export function builtInFonts(fonts) {
  const found = fonts.filter((font) => font.folder === null);
  if (found.length === 0) throw new Error("The app's list has no font that comes with it.");
  return found;
}

/** Stops when a font of the app is missing or changed, or when any known font has no licence text. */
export function checkFonts(dir, fonts) {
  const wrong = [];
  for (const { file, sha256 } of builtInFonts(fonts)) {
    const font = path.join(dir, file);
    if (!existsSync(font)) wrong.push(`${file} is missing`);
    else if (createHash("sha256").update(readFileSync(font)).digest("hex") !== sha256) wrong.push(`${file} is not the file the app expects`);
  }
  for (const { licence } of fonts) {
    const text = path.join(dir, "licences", licence);
    if (!existsSync(text)) wrong.push(`licences/${licence} is missing`);
    else if (!readFileSync(text, "utf8").includes("SIL OPEN FONT LICENSE")) wrong.push(`licences/${licence} is not a font licence`);
  }
  if (wrong.length > 0) throw new Error(`The caption fonts in ${dir} are not complete: ${wrong.join(", ")}.`);
}

/** Copies only what the app's list names, so a font someone put there to try it stays out. */
export function copyFonts(from, to, fonts) {
  checkFonts(from, fonts);
  mkdirSync(path.join(to, "licences"), { recursive: true });
  for (const { file } of builtInFonts(fonts)) copyFileSync(path.join(from, file), path.join(to, file));
  for (const { licence } of fonts) copyFileSync(path.join(from, "licences", licence), path.join(to, "licences", licence));
}
