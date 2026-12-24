import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_FONT_ID, fontEntry, type FontEntry } from "./catalog.js";
import { readFont, type FontMetrics } from "./truetype.js";

/** A font that is on this computer and was checked just now. */
export interface LoadedFont {
  readonly entry: FontEntry;
  readonly data: Buffer;
  readonly metrics: FontMetrics;
}

/** The font to draw captions in, and the one for characters it doesn't have. */
export interface CaptionFonts {
  readonly main: LoadedFont;
  readonly spare: LoadedFont;
  /** Says that another font is used than the one asked for. */
  readonly note: string | null;
}

export interface FontFolders {
  /** Comes with the app. */
  readonly builtIn: string;
  /** In the data folder, for fonts the user downloaded. */
  readonly downloaded: string;
}

export class FontStore {
  constructor(private readonly folders: FontFolders) {}

  /** Null when the font is unknown, not on this computer, or not the file it should be. */
  async load(id: string): Promise<LoadedFont | null> {
    const entry = fontEntry(id);
    if (entry === null) return null;
    let data: Buffer;
    try {
      data = await readFile(path.join(entry.folder === null ? this.folders.builtIn : this.folders.downloaded, entry.file));
    } catch (error) {
      // Whatever the disk says, the font can't be used; the caller falls back and tells the user.
      if (error instanceof Error && "code" in error) return null;
      throw error;
    }
    if (createHash("sha256").update(data).digest("hex") !== entry.sha256) return null;
    return { entry, data, metrics: readFont(data) };
  }

  /** Null when even the app's own font can't be used. */
  async forCaptions(id: string): Promise<CaptionFonts | null> {
    const spare = await this.load(DEFAULT_FONT_ID);
    if (spare === null) return null;
    if (id === DEFAULT_FONT_ID) return { main: spare, spare, note: null };
    const main = await this.load(id);
    if (main !== null) return { main, spare, note: null };
    const name = fontEntry(id)?.name;
    const what = name === undefined ? "The chosen caption font is not known to this version" : `The caption font ${name} is not on this computer`;
    return { main: spare, spare, note: `${what}, so ${spare.entry.name} was used.` };
  }
}
