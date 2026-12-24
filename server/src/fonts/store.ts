import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FontList } from "@powsy/shared";
import { cleanUp } from "../media/cleanUp.js";
import { RequestError } from "../requestError.js";
import { DEFAULT_FONT_ID, FONTS, type FontEntry } from "./catalog.js";
import { downloadFont, type Fetch } from "./download.js";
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

const isMissing = (error: unknown): boolean => error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");

export class FontStore {
  /** By font id, so that asking twice for the same font fetches it once. */
  private readonly downloads = new Map<string, Promise<void>>();
  private readonly closing = new AbortController();

  constructor(
    private readonly folders: FontFolders,
    private readonly fetchFile: Fetch = fetch,
    private readonly known: readonly FontEntry[] = FONTS,
  ) {}

  async list(): Promise<FontList> {
    const fonts = await Promise.all(
      this.known.map(async ({ id, name, bytes, folder }) => ({ id, name, sizeBytes: bytes, builtIn: folder === null, installed: (await this.load(id)) !== null })),
    );
    return { fonts };
  }

  /** True when the font was fetched, false when it was here already. */
  async download(id: string): Promise<boolean> {
    const entry = this.libraryFont(id, "It comes with the app. If it is missing, install the app again.");
    const running = this.downloads.get(id);
    if (running !== undefined) {
      await running;
      return false;
    }
    let fetched = false;
    const work = async (): Promise<void> => {
      if ((await this.load(id)) !== null) return;
      await this.save(entry, await downloadFont(entry, { fetch: this.fetchFile, signal: this.closing.signal }));
      fetched = true;
    };
    const download = work().finally(() => this.downloads.delete(id));
    this.downloads.set(id, download);
    await download;
    return fetched;
  }

  /** The new file takes its real name only when it is complete. */
  private async save(entry: FontEntry, data: Buffer): Promise<void> {
    const { builtIn, downloaded } = this.folders;
    const target = path.join(downloaded, entry.file);
    const partial = `${target}.part`;
    const licence = path.join(downloaded, entry.licence);
    try {
      await mkdir(downloaded, { recursive: true });
      // The font's licence asks for its text to stay with the file.
      await copyFile(path.join(builtIn, "licences", entry.licence), licence);
      await writeFile(partial, data);
      await rename(partial, target);
    } catch (error) {
      await Promise.all([cleanUp(partial), cleanUp(licence)]);
      const full = error instanceof Error && "code" in error && error.code === "ENOSPC";
      throw new RequestError(500, full ? `The disk is full, so ${entry.name} could not be saved.` : `${entry.name} was downloaded but could not be saved in the app's data folder.`, { cause: error });
    }
  }

  /**
   * Deletes a downloaded font. Nothing here waits, so the caller's check that the font is
   * not in use still holds when the file goes. True when there was a file to delete.
   */
  remove(id: string): boolean {
    const entry = this.libraryFont(id, "It comes with the app, so it can't be removed.");
    if (this.downloads.has(id)) throw new RequestError(409, `${entry.name} is still being downloaded.`);
    try {
      rmSync(path.join(this.folders.downloaded, entry.file));
    } catch (error) {
      if (isMissing(error)) return false;
      throw new RequestError(409, `${entry.name} could not be removed because another program is using the file. Try again in a moment.`, { cause: error });
    }
    rmSync(path.join(this.folders.downloaded, entry.licence), { force: true });
    return true;
  }

  /** Stops the downloads that are still running and waits for them to end. */
  async stop(): Promise<void> {
    this.closing.abort();
    await Promise.allSettled(this.downloads.values());
  }

  private entry(id: string): FontEntry | null {
    return this.known.find((f) => f.id === id) ?? null;
  }

  private libraryFont(id: string, whyNot: string): FontEntry & { readonly folder: string } {
    const entry = this.entry(id);
    if (entry === null) throw new RequestError(404, "No such font.");
    const { folder } = entry;
    if (folder === null) throw new RequestError(409, whyNot);
    return { ...entry, folder };
  }

  /** Null when the font is unknown, not on this computer, or not the file it should be. */
  async load(id: string): Promise<LoadedFont | null> {
    const entry = this.entry(id);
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
    const name = this.entry(id)?.name;
    const what = name === undefined ? "The chosen caption font is not known to this version" : `The caption font ${name} is not on this computer`;
    return { main: spare, spare, note: `${what}, so ${spare.entry.name} was used.` };
  }
}
