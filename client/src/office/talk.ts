// Speech: banter, drop reactions and the batch line, never more than two at once.
// These change the working copy of the bots and pending lines that one step owns.
import type { BotId } from "@powsy/shared";
import { BATCH_LINE, BUBBLE_MS, DROP_REACTIONS, DROP_SPEAKERS, EXCHANGES, MAX_SAY, PAIR_GAP_MS, SOLO_GAP_MS, SOLO_LINES } from "./banter";
import { behaviour } from "./movement";
import type { Dice } from "./random";
import type { Bubble, OfficeBot, PendingLine } from "./types";

export interface Talk {
  bots: OfficeBot[];
  pending: PendingLine[];
  nextSoloMs: number;
  nextPairMs: number;
}

export function isBatchLine(bubble: Bubble | null): boolean {
  return bubble?.kind === "say" && bubble.text === BATCH_LINE;
}

function sayCount(talk: Talk): number {
  return talk.bots.filter((b) => b.bubble?.kind === "say").length;
}

function say(talk: Talk, botId: BotId, text: string, nowMs: number): void {
  const bubble: Bubble = { kind: "say", text, untilMs: nowMs + BUBBLE_MS };
  talk.bots = talk.bots.map((b) => (b.id === botId ? { ...b, bubble, lastLine: text } : b));
}

/** What each bot said last, so nobody repeats a line that was only just heard. */
function heard(talk: Talk): Set<string | null> {
  return new Set(talk.bots.map((b) => b.lastLine));
}

/** Idle, silent and with no line waiting. */
function free(talk: Talk): OfficeBot[] {
  return talk.bots.filter((b) => behaviour(b) === "idle" && b.bubble === null && !talk.pending.some((p) => p.botId === b.id));
}

export function hush(talk: Talk): void {
  talk.bots = talk.bots.map((b) => (b.bubble?.kind === "say" ? { ...b, bubble: null } : b));
  talk.pending = [];
}

/** A file drag cuts the chatter: up to three idle bots react, each with its own line. */
export function reactToDrop(talk: Talk, nowMs: number, dice: Dice): void {
  talk.bots = talk.bots.map((b) => (b.bubble?.kind === "say" && !isBatchLine(b.bubble) ? { ...b, bubble: null } : b));
  talk.pending = [];
  const lines = [...DROP_REACTIONS];
  for (let i = 0; i < DROP_SPEAKERS; i += 1) {
    const bot = dice.pick(free(talk));
    if (bot === undefined) return;
    const line = dice.pick(lines.filter((l) => l !== bot.lastLine));
    if (line === undefined) return;
    lines.splice(lines.indexOf(line), 1);
    talk.pending.push({ botId: bot.id, text: line, atMs: nowMs });
  }
}

/** The Manager announces a new batch over whatever it was showing. */
export function announceBatch(talk: Talk, nowMs: number): void {
  talk.pending = talk.pending.filter((p) => p.botId !== "manager");
  const others = talk.bots.filter((b) => b.id !== "manager" && b.bubble?.kind === "say");
  if (others.length >= MAX_SAY) {
    const oldest = others.reduce((a, b) => ((b.bubble?.untilMs ?? 0) < (a.bubble?.untilMs ?? 0) ? b : a));
    talk.bots = talk.bots.map((b) => (b.id === oldest.id ? { ...b, bubble: null } : b));
  }
  say(talk, "manager", BATCH_LINE, nowMs);
}

/** Lines already promised (replies and reactions) go out before anything new. */
function deliverPending(talk: Talk, nowMs: number): void {
  const waiting: PendingLine[] = [];
  for (const line of talk.pending) {
    const bot = talk.bots.find((b) => b.id === line.botId);
    if (bot === undefined || behaviour(bot) !== "idle") continue;
    if (line.atMs <= nowMs && bot.bubble === null && sayCount(talk) < MAX_SAY) say(talk, line.botId, line.text, nowMs);
    else waiting.push(line);
  }
  talk.pending = waiting;
}

function solo(talk: Talk, nowMs: number, dice: Dice): void {
  if (nowMs < talk.nextSoloMs || sayCount(talk) >= MAX_SAY) return;
  const bot = dice.pick(free(talk));
  if (bot === undefined) return;
  const recent = heard(talk);
  const line = dice.pick(SOLO_LINES.filter((l) => !recent.has(l)));
  if (line === undefined) return;
  say(talk, bot.id, line, nowMs);
  talk.nextSoloMs = nowMs + dice.between(SOLO_GAP_MS.min, SOLO_GAP_MS.max);
}

/** Two bots in the lounge: one line now, the answer when it ends. */
function exchange(talk: Talk, nowMs: number, dice: Dice): void {
  if (nowMs < talk.nextPairMs || sayCount(talk) >= MAX_SAY) return;
  const ready = free(talk).filter((b) => b.mode === "lounge");
  if (ready.length < 2) return;
  const first = dice.pick(ready);
  const second = dice.pick(ready.filter((b) => b.id !== first?.id));
  if (first === undefined || second === undefined) return;
  const recent = heard(talk);
  const lines = dice.pick(EXCHANGES.filter((pair) => !pair.some((l) => recent.has(l))));
  if (lines === undefined) return;
  say(talk, first.id, lines[0], nowMs);
  talk.pending.push({ botId: second.id, text: lines[1], atMs: nowMs + BUBBLE_MS });
  talk.nextPairMs = nowMs + dice.between(PAIR_GAP_MS.min, PAIR_GAP_MS.max);
}

export function banter(talk: Talk, nowMs: number, dice: Dice): void {
  deliverPending(talk, nowMs);
  solo(talk, nowMs, dice);
  exchange(talk, nowMs, dice);
}
