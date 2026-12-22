// What the bots say, and how often.
import type { Bubble } from "./types";

export const BUBBLE_MS = 3200;
export const SOLO_GAP_MS = { min: 6000, max: 10000 } as const;
export const PAIR_GAP_MS = { min: 12000, max: 18000 } as const;
export const MAX_SAY = 2;
export const DROP_SPEAKERS = 3;

export const SOLO_LINES: readonly string[] = [
  "Ang tahimik ngayon. Sarap mag-break.",
  "Kape muna bago ang next batch.",
  "Sino may hawak ng remote?",
  "Practice muna ako sa arcade.",
  "Ready na ako, bigay n'yo lang ang videos.",
  "Grabe, ang lambot ng beanbag na 'to.",
  "One more game, promise.",
  "Full battery na ako.",
  "May bagong trend daw sa TikTok.",
  "Sana marami tayong views mamaya.",
  "Lunch, after office, midnight scroll. Memorized ko na.",
  "Stretch break muna.",
];

export const EXCHANGES: readonly (readonly [string, string])[] = [
  ["Laro tayo ng pool?", "Sige, pero talo ka na naman."],
  ["Anong oras ang next post?", "Twelve, lunch slot."],
  ["Pahingi ng kape.", "Last cup na 'yan, ha."],
  ["Ang galing ng caption mo kanina.", "Syempre, Taglish expert ako."],
  ["Rematch tayo sa arcade.", "Ayoko na, bugbog na ako."],
  ["Nakita mo 'yung bagong video?", "Oo, pang-viral 'yon."],
  ["Sino'ng magluluto ngayon?", "Robot tayo, wala tayong kusina."],
  ["Pahinga muna tayo.", "Basta pag may batch, takbo agad."],
];

export const DROP_REACTIONS: readonly string[] = [
  "May bagong videos!",
  "Ako na bahala!",
  "Tara, trabaho na!",
  "Ayos, may gagawin na tayo!",
  "Kuha ko na!",
  "Sige, papunta na!",
];

export const BATCH_LINE = "Okay team, simula na ang batch!";

const stays = (kind: Bubble["kind"], text: string): Bubble => Object.freeze({ kind, text, untilMs: Number.POSITIVE_INFINITY });

/** Bubbles that last as long as the state does; one object each, so nothing re-renders while unchanged. */
export const THINK_BUBBLE = stays("think", "...");
export const DONE_BUBBLE = stays("done", "Done");
export const WARNING_BUBBLE = stays("warning", "Check this");
export const ERROR_BUBBLE = stays("error", "Failed");
