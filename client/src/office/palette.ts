// The office colours, read from the theme's CSS variables, and the shading done with them.
import { BOT_IDS, type BotId } from "@powsy/shared";
import { useSyncExternalStore } from "react";

const SCENE_KEYS = ["floor", "floorAlt", "wall", "wallSide", "wood", "metal", "fabric", "screen", "neon", "glow", "shadow", "face", "ok"] as const;

type SceneKey = (typeof SCENE_KEYS)[number];

export type OfficePalette = Readonly<Record<SceneKey, string>> & { readonly bots: Readonly<Record<BotId, string>> };

/** The three visible sides of a block. */
export interface Shades {
  readonly top: string;
  readonly left: string;
  readonly right: string;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

// The CSS minifier may shorten colours, so every hex length is accepted.
function parseHex(colour: string): Rgba | null {
  const match = /^#([0-9a-f]{3,8})$/i.exec(colour);
  const digits = match?.[1];
  if (digits === undefined || digits.length === 5 || digits.length === 7) return null;
  const full = digits.length < 5 ? digits.replace(/./g, "$&$&") : digits;
  const part = (i: number): number => Number.parseInt(full.slice(i, i + 2), 16);
  return { r: part(0), g: part(2), b: part(4), a: full.length === 8 ? part(6) / 255 : 1 };
}

function mix(colour: string, towards: number, amount: number): string {
  const rgb = parseHex(colour);
  if (rgb === null) return colour;
  const channel = (value: number): string =>
    Math.round(value + (towards - value) * amount)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

export function lighten(colour: string, amount: number): string {
  return mix(colour, 255, amount);
}

export function darken(colour: string, amount: number): string {
  return mix(colour, 0, amount);
}

export function withAlpha(colour: string, alpha: number): string {
  const rgb = parseHex(colour);
  return rgb === null ? colour : `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export function isTransparent(colour: string): boolean {
  if (colour === "" || colour === "transparent") return true;
  if (/^rgba\([^)]*,\s*0(\.0+)?\s*\)$/.test(colour)) return true;
  return parseHex(colour)?.a === 0;
}

export function shadesOf(colour: string): Shades {
  return { top: lighten(colour, 0.2), left: colour, right: darken(colour, 0.2) };
}

function tokenName(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

export function readPalette(root: Element = document.documentElement): OfficePalette {
  const style = getComputedStyle(root);
  const token = (name: string): string => style.getPropertyValue(name).trim() || "transparent";
  const scene = Object.fromEntries(
    SCENE_KEYS.map((key) => [key, token(key === "ok" ? "--ok" : `--office-${tokenName(key)}`)]),
  ) as Record<SceneKey, string>;
  const bots = Object.fromEntries(BOT_IDS.map((id) => [id, token(`--bot-${id}`)])) as Record<BotId, string>;
  return Object.freeze({ ...scene, bots: Object.freeze(bots) });
}

let snapshot: OfficePalette | null = null;

function samePalette(a: OfficePalette, b: OfficePalette): boolean {
  return SCENE_KEYS.every((key) => a[key] === b[key]) && BOT_IDS.every((id) => a.bots[id] === b.bots[id]);
}

/** The last palette object for as long as the colours stay the same. */
function currentPalette(): OfficePalette {
  const next = readPalette();
  if (snapshot === null || !samePalette(snapshot, next)) snapshot = next;
  return snapshot;
}

function watchTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    observer.disconnect();
  };
}

/** The palette of the theme in use; a new object only after the colours change. */
export function usePalette(): OfficePalette {
  return useSyncExternalStore(watchTheme, currentPalette);
}
