/*
 * Draws the sample pictures the settings page shows for each caption font, from the font
 * files themselves. Run by hand when the list of fonts changes:
 *   npm run make:font-samples --workspace server -- <folder with the downloadable fonts>
 * Needs FFmpeg. The pictures are committed; the downloadable fonts are not.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { defaultRepoRoot } from "../src/config.js";
import { FONTS } from "../src/fonts/catalog.js";
import { readFont } from "../src/fonts/truetype.js";
import { findExecutable, runProcess } from "../src/proc/run.js";

const TEXT = "Ang ganda nito!";
const WIDTH = 480;
const HEIGHT = 120;
const CAPITALS = 38;
const WIDEST = 432;

const library = process.argv[2];
if (library === undefined) throw new Error("Say which folder holds the downloadable fonts.");
const ffmpeg = await findExecutable("ffmpeg", { env: process.env, platform: process.platform });
if (ffmpeg === null) throw new Error("ffmpeg was not found on PATH.");

const root = defaultRepoRoot();
const samples = path.join(root, "client", "public", "font-samples");
await mkdir(samples, { recursive: true });

for (const font of FONTS) {
  const folder = font.folder === null ? path.join(root, "server", "fonts") : path.resolve(library);
  const data = await readFile(path.join(folder, font.file));
  if (createHash("sha256").update(data).digest("hex") !== font.sha256) throw new Error(`${font.file} is not the file the app knows.`);
  const { capHeight, advance } = readFont(data);
  const ems = Array.from(TEXT, (char) => advance(char.codePointAt(0) ?? 0) ?? 0).reduce((sum, width) => sum + width, 0);
  // Capitals of one height, unless the line would not fit.
  const size = Math.floor(Math.min(CAPITALS / capHeight, WIDEST / ems));
  const base = Math.round((HEIGHT + size * capHeight) / 2);
  const picture = `color=c=0x20262d:s=${WIDTH}x${HEIGHT},format=rgb24,drawtext=fontfile=${font.file}:text='${TEXT}':fontsize=${size}:fontcolor=white:x=(w-text_w)/2:y=${base}-max_glyph_a,format=gray`;
  const made = await runProcess(ffmpeg, {
    // From the font's own folder: a Windows path inside a filter needs three layers of escaping.
    cwd: folder,
    args: ["-nostdin", "-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", picture, "-frames:v", "1", "-compression_level", "100", path.join(samples, `${font.id}.png`)],
    timeoutMs: 60_000,
  });
  if (made.exitCode !== 0) throw new Error(`${font.name}: ${made.stderr.trim()}`);
}
console.log(`${FONTS.length} sample pictures are in ${samples}`);
