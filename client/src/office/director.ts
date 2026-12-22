// Decides what every bot in the office does next. Pure: the clock and the random state come in
// with the arguments, and each step returns a new simulation.
//
// A bot either holds a lounge spot (it is there or walking to it) or holds none, which means it
// is bound for its desk. Speed, mode and target all follow from that.
import { BOT_IDS, type BotId, type BotState } from "@powsy/shared";
import { DONE_BUBBLE, ERROR_BUBBLE, PAIR_GAP_MS, SOLO_GAP_MS, THINK_BUBBLE, WARNING_BUBBLE } from "./banter";
import { OFFICE_MAP } from "./map";
import { behaviour, move, spotTile } from "./movement";
import { createDice, type Dice } from "./random";
import { announceBatch, banter, hush, isBatchLine, reactToDrop, type Talk } from "./talk";
import type { Bubble, OfficeBot, OfficeSim, SimInput } from "./types";

export { botPosition } from "./movement";
export type { Tile } from "./map";
export type { Bubble, OfficeBot, OfficeMode, OfficeSim, PendingLine, SimInput } from "./types";

const MAX_STEP_MS = 100;
const DONE_STAY_MS = 10_000;
const STAY_MS = { min: 8000, max: 20_000 } as const;
const LOADER_RETURN_MS = 6000;

/** The bubble a bot's state calls for. "Done" shows only while it is still at its desk. */
function stateBubble(bot: OfficeBot): Bubble | null {
  switch (behaviour(bot)) {
    case "working":
      return THINK_BUBBLE;
    case "warning":
      return WARNING_BUBBLE;
    case "error":
      return ERROR_BUBBLE;
    case "done":
      return bot.mode === "desk" && !bot.doneDot ? DONE_BUBBLE : null;
    case "idle":
      return null;
  }
}

function bubbleFor(bot: OfficeBot, input: SimInput): Bubble | null {
  const current = bot.bubble;
  const running = current?.kind === "say" && current.untilMs > input.nowMs && !input.reducedMotion;
  if (running && (isBatchLine(current) || behaviour(bot) === "idle")) return current;
  return stateBubble(bot);
}

function createBot(id: BotId, input: SimInput, dice: Dice): OfficeBot {
  const state = input.states[id];
  const acts = behaviour({ id, state });
  // Done bots start in the lounge, so opening the office does not replay the celebration.
  const spot = acts === "idle" || acts === "done" ? OFFICE_MAP.defaultSpots[id] : null;
  const desk = OFFICE_MAP.stands[id].tile;
  const bot: OfficeBot = {
    id,
    tile: (spot === null ? undefined : spotTile(spot)) ?? desk,
    next: null,
    progress: 0,
    path: [],
    mode: spot === null ? "desk" : "lounge",
    state,
    spot,
    stayUntilMs: acts === "idle" ? input.nowMs + dice.between(STAY_MS.min, STAY_MS.max) : 0,
    doneAtMs: null,
    doneDot: acts === "done",
    bubble: null,
    lastLine: null,
  };
  return { ...bot, bubble: stateBubble(bot) };
}

export function createSim(seed: number, input: SimInput): OfficeSim {
  const dice = createDice(seed);
  const bots = BOT_IDS.map((id) => createBot(id, input, dice));
  return {
    bots,
    nowMs: input.nowMs,
    nextSoloMs: input.nowMs + dice.between(SOLO_GAP_MS.min, SOLO_GAP_MS.max),
    nextPairMs: input.nowMs + dice.between(PAIR_GAP_MS.min, PAIR_GAP_MS.max),
    rngState: dice.state(),
    pending: [],
    batchKey: input.batchKey,
    loadedAtMs: input.nowMs,
    dragWasActive: false,
    loaderReturnAtMs: null,
  };
}

function changeState(bot: OfficeBot, state: BotState, nowMs: number, newBatch: boolean): OfficeBot {
  const changed = { ...bot, state };
  const acts = behaviour(changed);
  // A whole batch can pass while the tab is hidden: its bots are done again, not still.
  const doneAgain = newBatch && acts === "done";
  if (bot.state === state && !doneAgain) return bot;
  // Phase 5 bots always act idle: nothing else about them changes.
  if (acts === behaviour(bot) && !doneAgain) return changed;
  const reset = { ...changed, doneAtMs: acts === "done" ? nowMs : null, doneDot: false };
  // Work calls it to the desk; going idle is handled with the other idle bots.
  return acts === "idle" ? reset : { ...reset, spot: null, stayUntilMs: 0 };
}

/** A spot nobody else holds and that is not the one it is on. */
function freeSpot(bot: OfficeBot, bots: readonly OfficeBot[], dice: Dice): string | null {
  const open = OFFICE_MAP.spots.filter((s) => s.id !== bot.spot && !bots.some((b) => b.spot === s.id));
  return dice.pick(open)?.id ?? bot.spot;
}

/** Gives the bot its spot (or takes it away) before it moves. `held` keeps the Loader at its desk. */
function decide(bot: OfficeBot, bots: readonly OfficeBot[], input: SimInput, held: boolean, dice: Dice): OfficeBot {
  const goTo = (spot: string | null): OfficeBot => ({ ...bot, spot, stayUntilMs: 0 });
  const acts = behaviour(bot);
  // The dot means it has been done for a while and is resting, so a file drag calls it too.
  if (held && (acts === "idle" || (acts === "done" && bot.doneDot))) return bot.spot === null ? bot : goTo(null);
  if (acts === "done") {
    const waited = bot.doneDot || (bot.doneAtMs !== null && input.nowMs >= bot.doneAtMs + DONE_STAY_MS);
    const rested = bot.spot === null && waited;
    return rested ? { ...goTo(freeSpot(bot, bots, dice)), doneDot: true } : bot;
  }
  if (acts !== "idle") return bot;
  if (bot.spot === null) return goTo(freeSpot(bot, bots, dice));
  const bored = !input.reducedMotion && bot.mode === "lounge" && bot.stayUntilMs > 0 && input.nowMs >= bot.stayUntilMs;
  return bored ? goTo(freeSpot(bot, bots, dice)) : bot;
}

/** Starts the clock on a stay once an idle bot has arrived. */
function settle(bot: OfficeBot, input: SimInput, dice: Dice): OfficeBot {
  if (input.reducedMotion) return { ...bot, stayUntilMs: 0 };
  const arrived = behaviour(bot) === "idle" && bot.mode === "lounge" && bot.stayUntilMs === 0;
  return arrived ? { ...bot, stayUntilMs: input.nowMs + dice.between(STAY_MS.min, STAY_MS.max) } : bot;
}

/** When the Loader should leave the desk it went to for a file drag; null when nothing is due. */
function loaderReturn(sim: OfficeSim, input: SimInput, loader: BotState): number | null {
  if (input.dragActive) return null;
  const due = sim.dragWasActive ? input.nowMs + LOADER_RETURN_MS : sim.loaderReturnAtMs;
  const busy = loader !== "idle" && loader !== "done";
  return due === null || busy || input.nowMs >= due ? null : due;
}

/** Moves every stored time by `ms`, for when the computer's clock is set back. */
function shiftTimes(sim: OfficeSim, ms: number): OfficeSim {
  const at = (time: number | null): number | null => (time === null ? null : time + ms);
  return {
    ...sim,
    bots: sim.bots.map((b) => ({
      ...b,
      stayUntilMs: b.stayUntilMs === 0 ? 0 : b.stayUntilMs + ms,
      doneAtMs: at(b.doneAtMs),
      bubble: b.bubble?.kind === "say" ? { ...b.bubble, untilMs: b.bubble.untilMs + ms } : b.bubble,
    })),
    nowMs: sim.nowMs + ms,
    nextSoloMs: sim.nextSoloMs + ms,
    nextPairMs: sim.nextPairMs + ms,
    pending: sim.pending.map((p) => ({ ...p, atMs: p.atMs + ms })),
    loadedAtMs: sim.loadedAtMs + ms,
    loaderReturnAtMs: at(sim.loaderReturnAtMs),
  };
}

export function stepSim(previous: OfficeSim, input: SimInput): OfficeSim {
  const sim = input.nowMs < previous.nowMs ? shiftTimes(previous, input.nowMs - previous.nowMs) : previous;
  const dice = createDice(sim.rngState);
  const dtMs = Math.min(MAX_STEP_MS, Math.max(0, input.nowMs - sim.nowMs));
  const newKey = input.batchKey !== sim.batchKey;
  const talk: Talk = {
    bots: sim.bots.map((b) => changeState(newKey ? { ...b, doneDot: false } : b, input.states[b.id], input.nowMs, newKey)),
    pending: [...sim.pending],
    nextSoloMs: sim.nextSoloMs,
    nextPairMs: sim.nextPairMs,
  };

  if (input.dragActive && !sim.dragWasActive) reactToDrop(talk, input.nowMs, dice);
  const loaderReturnAtMs = loaderReturn(sim, input, input.states.loader);
  const loaderHeld = input.dragActive || loaderReturnAtMs !== null;

  // In order, so that each bot sees the spots the ones before it have taken.
  talk.bots.forEach((bot, i) => {
    const decided = decide(bot, talk.bots, input, loaderHeld && bot.id === "loader", dice);
    const moved = settle(move(decided, dtMs, input.reducedMotion), input, dice);
    talk.bots[i] = { ...moved, bubble: bubbleFor(moved, input) };
  });

  if (input.reducedMotion) {
    hush(talk);
  } else {
    // Only a batch made after the page loaded is news, and only while it is still going.
    const manager = input.states.manager;
    const starting = manager === "idle" || manager === "working";
    if (newKey && starting && input.batchKey !== null && input.batchCreatedMs !== null && input.batchCreatedMs >= sim.loadedAtMs) {
      announceBatch(talk, input.nowMs);
    }
    banter(talk, input.nowMs, dice);
  }

  return {
    bots: talk.bots,
    rngState: dice.state(),
    nowMs: input.nowMs,
    nextSoloMs: talk.nextSoloMs,
    nextPairMs: talk.nextPairMs,
    pending: talk.pending,
    batchKey: input.batchKey,
    loadedAtMs: sim.loadedAtMs,
    dragWasActive: input.dragActive,
    loaderReturnAtMs,
  };
}
