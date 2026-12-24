/*
 * Reads from a TrueType file the few numbers that line breaking needs: how wide each
 * character is and how tall the capitals are. All lengths are parts of the font size (em).
 */

export interface FontMetrics {
  /** FFmpeg's text renderer takes a font size to mean these two added together. */
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  /** Width of one character; null when the font doesn't have it. */
  readonly advance: (codePoint: number) => number | null;
}

export class FontFileError extends Error {
  constructor(what: string) {
    super(`This font file can't be used: ${what}.`);
    this.name = "FontFileError";
  }
}

type GlyphOf = (codePoint: number) => number;

/** Characters up to U+FFFF, in segments. */
function readFormat4(map: Buffer): GlyphOf {
  const count = map.readUInt16BE(6) / 2;
  const ends = 14;
  const starts = ends + count * 2 + 2;
  const deltas = starts + count * 2;
  const offsets = deltas + count * 2;
  return (codePoint) => {
    if (codePoint > 0xffff) return 0;
    for (let i = 0; i < count; i++) {
      if (map.readUInt16BE(ends + i * 2) < codePoint) continue;
      const start = map.readUInt16BE(starts + i * 2);
      if (start > codePoint) return 0;
      const delta = map.readUInt16BE(deltas + i * 2);
      const offset = map.readUInt16BE(offsets + i * 2);
      if (offset === 0) return (codePoint + delta) & 0xffff;
      const glyph = map.readUInt16BE(offsets + i * 2 + offset + (codePoint - start) * 2);
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
    }
    return 0;
  };
}

/** Any character, in groups. */
function readFormat12(map: Buffer): GlyphOf {
  const count = map.readUInt32BE(12);
  return (codePoint) => {
    for (let i = 0; i < count; i++) {
      const at = 16 + i * 12;
      if (map.readUInt32BE(at + 4) < codePoint) continue;
      const start = map.readUInt32BE(at);
      return start > codePoint ? 0 : map.readUInt32BE(at + 8) + codePoint - start;
    }
    return 0;
  };
}

function readCharacterMap(cmap: Buffer): GlyphOf {
  const tables = Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => {
    const at = 4 + i * 8;
    const table = cmap.subarray(cmap.readUInt32BE(at + 4));
    return { platform: cmap.readUInt16BE(at), encoding: cmap.readUInt16BE(at + 2), format: table.readUInt16BE(0), table };
  });
  // Unicode tables only: platform 0, and Windows (3) with encodings 1 and 10.
  const unicode = tables.filter((t) => t.platform === 0 || (t.platform === 3 && (t.encoding === 1 || t.encoding === 10)));
  const full = unicode.find((t) => t.format === 12);
  if (full !== undefined) return readFormat12(full.table);
  const basic = unicode.find((t) => t.format === 4);
  if (basic !== undefined) return readFormat4(basic.table);
  throw new FontFileError("it has no list of characters");
}

function read(data: Buffer): FontMetrics {
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < data.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    const start = data.readUInt32BE(at + 8);
    tables.set(data.toString("latin1", at, at + 4), data.subarray(start, start + data.readUInt32BE(at + 12)));
  }
  const table = (name: string): Buffer => {
    const found = tables.get(name);
    if (found === undefined) throw new FontFileError(`it has no ${name.trim()} table`);
    return found;
  };

  const em = table("head").readUInt16BE(18);
  const os2 = table("OS/2");
  if (em === 0 || os2.readUInt16BE(0) < 2) throw new FontFileError("it doesn't say how tall its letters are");
  const capHeight = os2.readInt16BE(88) / em;
  const ascent = os2.readUInt16BE(74) / em;
  const descent = os2.readUInt16BE(76) / em;
  if (capHeight <= 0 || ascent + descent <= 0) throw new FontFileError("it doesn't say how tall its letters are");

  const widths = table("hmtx");
  const widthCount = table("hhea").readUInt16BE(34);
  const glyphOf = readCharacterMap(table("cmap"));
  const known = new Map<number, number | null>();
  const advance = (codePoint: number): number | null => {
    const cached = known.get(codePoint);
    if (cached !== undefined) return cached;
    const glyph = glyphOf(codePoint);
    // Glyphs past the end of the list are as wide as the last one in it.
    const width = glyph === 0 ? null : widths.readUInt16BE(Math.min(glyph, widthCount - 1) * 4) / em;
    known.set(codePoint, width);
    return width;
  };
  advance(0x20);
  return { ascent, descent, capHeight, advance };
}

export function readFont(data: Buffer): FontMetrics {
  try {
    return read(data);
  } catch (error) {
    // A cut-off file makes a read run past its end.
    if (error instanceof RangeError) throw new FontFileError("it is damaged");
    throw error;
  }
}
