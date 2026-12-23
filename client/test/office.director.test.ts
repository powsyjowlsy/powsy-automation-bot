import { BOT_IDS, type BotId, type BotState } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { BATCH_LINE, DROP_REACTIONS, EXCHANGES, SOLO_LINES } from "../src/office/banter";
import { botPosition, createSim, stepSim, type OfficeBot, type OfficeSim, type SimInput } from "../src/office/director";
import { isWalkable, OFFICE_MAP, type Tile } from "../src/office/map";

const T0 = 1_000_000;
const STEP = 16;
type States = Partial<Record<BotId, BotState>>;

function input(nowMs: number, states: States = {}, extra: Partial<SimInput> = {}): SimInput {
  const all = Object.fromEntries(BOT_IDS.map((id) => [id, states[id] ?? "idle"])) as Record<BotId, BotState>;
  return { nowMs, states: all, batchKey: null, batchCreatedMs: null, dragActive: false, reducedMotion: false, ...extra };
}

function bot(sim: OfficeSim, id: BotId): OfficeBot {
  const found = sim.bots.find((b) => b.id === id);
  if (found === undefined) throw new Error(`no bot ${id}`);
  return found;
}

const gap = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const stand = (id: BotId) => OFFICE_MAP.stands[id].tile;
const spotTile = (id: string | null) => {
  const spot = OFFICE_MAP.spots.find((s) => s.id === id);
  if (spot === undefined) throw new Error(`no spot ${String(id)}`);
  return spot.tile;
};
const says = (sim: OfficeSim) => sim.bots.filter((b) => b.bubble?.kind === "say");
const resting = (b: OfficeBot) => b.state === "idle" || (b.state === "done" && b.doneDot);

// Worked out once: the checks below look tiles up on every step of long runs.
const tileKey = (t: Tile) => `${t.x},${t.y}`;
const floorTiles = new Set(
  Array.from({ length: OFFICE_MAP.cols * OFFICE_MAP.rows }, (_, i) => ({ x: i % OFFICE_MAP.cols, y: Math.floor(i / OFFICE_MAP.cols) }))
    .filter((t) => isWalkable(t))
    .map(tileKey),
);

/** Holds on every step of every run. */
function check(before: OfficeSim, after: OfficeSim, still: boolean): void {
  const problems: string[] = [];
  if (says(after).length > 2) problems.push("more than 2 say bubbles");
  const spots = after.bots.flatMap((b) => (b.spot === null ? [] : [b.spot]));
  if (new Set(spots).size !== spots.length) problems.push("shared spot");
  for (const b of after.bots) {
    const chain = [b.tile, ...(b.next === null ? [] : [b.next]), ...b.path];
    if (!chain.every((t) => floorTiles.has(tileKey(t)))) problems.push(`${b.id} off the floor`);
    if (chain.some((t, i) => i > 0 && gap(t, chain[i - 1] ?? t) !== 1)) problems.push(`${b.id} jumps in its path`);
    if (!resting(b) && b.bubble?.kind === "say" && b.bubble.text !== BATCH_LINE) problems.push(`${b.id} chats while busy`);
    const moved = gap(botPosition(bot(before, b.id)), botPosition(b));
    if (!still && moved > 0.41) problems.push(`${b.id} moved ${String(moved)}`);
  }
  if (problems.length > 0) throw new Error(`${problems.join("; ")} at ${String(after.nowMs)}`);
}

interface Run {
  sim: OfficeSim;
  /** Steps every `step` ms for `ms`, returning each new say bubble seen. */
  play: (ms: number, states?: States, extra?: Partial<SimInput>) => { botId: BotId; text: string; atMs: number }[];
}

function run(seed = 7, states: States = {}, extra: Partial<SimInput> = {}, step = STEP): Run {
  let now = T0;
  const out: Run = {
    sim: createSim(seed, input(now, states, extra)),
    play: (ms, next = {}, more = {}) => {
      const heard: { botId: BotId; text: string; atMs: number }[] = [];
      for (const end = now + ms; now < end; ) {
        now = Math.min(end, now + step);
        const before = out.sim;
        const after = stepSim(before, input(now, next, more));
        check(before, after, more.reducedMotion === true);
        for (const b of says(after)) {
          if (bot(before, b.id).bubble !== b.bubble && b.bubble !== null) heard.push({ botId: b.id, text: b.bubble.text, atMs: now });
        }
        out.sim = after;
      }
      return heard;
    },
  };
  return out;
}

describe("createSim", () => {
  it("puts idle bots on the default spots", () => {
    const { sim } = run();
    expect(sim.bots.map((b) => b.id)).toEqual([...BOT_IDS]);
    for (const b of sim.bots) {
      expect(b.spot).toBe(OFFICE_MAP.defaultSpots[b.id]);
      expect(b.tile).toEqual(spotTile(b.spot));
      expect([b.mode, b.bubble, b.doneDot]).toEqual(["lounge", null, false]);
      expect(b.stayUntilMs - T0).toBeGreaterThanOrEqual(8000);
      expect(b.stayUntilMs - T0).toBeLessThan(20000);
    }
    expect(sim.nextSoloMs - T0).toBeGreaterThanOrEqual(6000);
    expect(sim.nextSoloMs - T0).toBeLessThan(10000);
    expect(sim.nextPairMs - T0).toBeGreaterThanOrEqual(12000);
    expect(sim.nextPairMs - T0).toBeLessThan(18000);
  });

  it("starts busy bots on their stand and done bots in the lounge with the dot", () => {
    const { sim } = run(7, { seo: "working", manager: "warning", scheduler: "error", loader: "done" });
    for (const id of ["seo", "manager", "scheduler"] as const) {
      expect(bot(sim, id)).toMatchObject({ tile: stand(id), mode: "desk", spot: null });
    }
    expect(bot(sim, "seo").bubble).toMatchObject({ kind: "think", text: "..." });
    expect(bot(sim, "manager").bubble).toMatchObject({ kind: "warning", text: "Check this" });
    expect(bot(sim, "scheduler").bubble).toMatchObject({ kind: "error", text: "Failed" });
    expect(bot(sim, "loader")).toMatchObject({ mode: "lounge", spot: "sofa-left", doneDot: true, bubble: null, state: "done" });
  });

  it("starts editor and rvs like any other bot", () => {
    const { sim } = run(7, { editor: "working", rvs: "done" });
    expect(bot(sim, "editor")).toMatchObject({ tile: stand("editor"), mode: "desk", spot: null, bubble: { kind: "think" } });
    expect(bot(sim, "rvs")).toMatchObject({ mode: "lounge", spot: OFFICE_MAP.defaultSpots.rvs, doneDot: true });
  });

  it("starts the stay of a bot that is already done", () => {
    const b = bot(run(7, { rvs: "done" }).sim, "rvs");
    expect(b.stayUntilMs - T0).toBeGreaterThanOrEqual(8000);
    expect(b.stayUntilMs - T0).toBeLessThan(20000);
  });
});

describe("stepSim", () => {
  it("is pure", () => {
    const r = run();
    const snapshot = JSON.stringify(r.sim);
    const next = input(T0 + 60_000, { seo: "working" }, { dragActive: true });
    expect(stepSim(r.sim, next)).toEqual(stepSim(r.sim, next));
    expect(JSON.stringify(r.sim)).toBe(snapshot);
  });

  it("rushes a working bot to its stand at 4 tiles a second", () => {
    const r = run();
    r.play(96, { seo: "working" });
    const moved = bot(r.sim, "seo");
    expect(moved).toMatchObject({ mode: "walking", spot: null });
    const travelled = moved.progress + gap(spotTile("pool-side"), moved.tile);
    expect(travelled).toBeCloseTo((4 * 96) / 1000, 5);
    expect(moved.bubble).toMatchObject({ kind: "think" });
    r.play(8000, { seo: "working" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "desk", tile: stand("seo") });
  });

  it("keeps the same state bubble object while nothing changes", () => {
    const r = run();
    r.play(16, { seo: "working" });
    const first = bot(r.sim, "seo").bubble;
    r.play(5000, { seo: "working" });
    expect(bot(r.sim, "seo").bubble).toBe(first);
    expect(first?.untilMs).toBe(Number.POSITIVE_INFINITY);
  });

  it("shows Done at the desk, leaves after 10 s at walking speed and keeps the dot until the batch changes", () => {
    const r = run(7, { seo: "working" }, { batchKey: "a" });
    r.play(16, { seo: "done" }, { batchKey: "a" });
    expect(bot(r.sim, "seo")).toMatchObject({ doneAtMs: T0 + 16, doneDot: false, bubble: { kind: "done", text: "Done" } });
    r.play(9984, { seo: "done" }, { batchKey: "a" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "desk", spot: null });
    r.play(16, { seo: "done" }, { batchKey: "a" });
    const left = bot(r.sim, "seo");
    expect(left.spot).not.toBeNull();
    expect(left).toMatchObject({ doneDot: true, mode: "walking", bubble: null });
    expect(left.progress).toBeCloseTo((2 * 16) / 1000, 5);
    r.play(15_000, { seo: "done" }, { batchKey: "a" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "lounge", spot: left.spot, doneDot: true });
    r.play(16, {}, { batchKey: "b" });
    expect(bot(r.sim, "seo").doneDot).toBe(false);
  });

  it("celebrates again when a whole new batch passed unseen", () => {
    const r = run(7, { seo: "done" }, { batchKey: "a" });
    r.play(16, { seo: "done" }, { batchKey: "b" });
    expect(bot(r.sim, "seo")).toMatchObject({ doneDot: false, spot: null, doneAtMs: T0 + 16 });
    r.play(40_000, { seo: "done" }, { batchKey: "b" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "lounge", doneDot: true });
  });

  it("carries on when the clock is set back", () => {
    const r = run(7);
    while (says(r.sim).length === 0) r.play(16);
    const talking = says(r.sim)[0];
    const back = 3_600_000;
    r.sim = stepSim(r.sim, input(r.sim.nowMs - back));
    expect(r.sim.nextSoloMs - r.sim.nowMs).toBeLessThanOrEqual(10_000);
    const until = bot(r.sim, talking?.id ?? "loader").bubble?.untilMs ?? 0;
    expect(until - r.sim.nowMs).toBeLessThanOrEqual(3200);
    let lines = 0;
    for (let i = 0; i < 1500; i += 1) {
      const before = r.sim;
      r.sim = stepSim(before, input(before.nowMs + 20));
      lines += says(r.sim).filter((b) => bot(before, b.id).bubble !== b.bubble).length;
    }
    expect(lines).toBeGreaterThan(2);
  });

  it("finishes the trip to the desk before showing Done", () => {
    const r = run();
    r.play(96, { seo: "working" });
    r.play(16, { seo: "done" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "walking", spot: null, bubble: null });
    r.play(8000, { seo: "done" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "desk", bubble: { kind: "done" } });
  });

  it("resets the done fields and walks back when the state leaves done", () => {
    const r = run(7, { seo: "working" });
    r.play(16, { seo: "done" });
    r.play(16);
    const b = bot(r.sim, "seo");
    expect(b).toMatchObject({ doneAtMs: null, doneDot: false, bubble: null });
    expect(b.spot).not.toBeNull();
  });

  it("keeps warning and error bots at the desk", () => {
    const r = run();
    r.play(40_000, { seo: "warning", scheduler: "error" });
    expect(bot(r.sim, "seo")).toMatchObject({ mode: "desk", bubble: { kind: "warning" } });
    expect(bot(r.sim, "scheduler")).toMatchObject({ mode: "desk", bubble: { kind: "error" } });
  });

  it.each(["editor", "rvs"] as const)("walks the %s to its desk when working", (id) => {
    const r = run();
    r.play(96, { [id]: "working" });
    expect(bot(r.sim, id)).toMatchObject({ mode: "walking", spot: null, bubble: { kind: "think" } });
    r.play(15_000, { [id]: "working" });
    expect(bot(r.sim, id)).toMatchObject({ mode: "desk", tile: stand(id), bubble: { kind: "think" } });
    r.play(16, { [id]: "done" });
    expect(bot(r.sim, id).bubble).toMatchObject({ kind: "done" });
  });

  it("starts the stay of a done bot when it gets back to the lounge", () => {
    const r = run(7, { seo: "working" });
    r.play(10_032, { seo: "done" });
    expect(bot(r.sim, "seo")).toMatchObject({ doneDot: true, mode: "walking", stayUntilMs: 0 });
    while (bot(r.sim, "seo").mode !== "lounge") r.play(16, { seo: "done" });
    const stay = bot(r.sim, "seo").stayUntilMs - r.sim.nowMs;
    expect(stay).toBeGreaterThanOrEqual(8000);
    expect(stay).toBeLessThan(20000);
  });

  it("turns from the tile it is moving into, without snapping", () => {
    const r = run();
    r.play(400, { posting: "working" });
    const before = bot(r.sim, "posting");
    expect(before.next).not.toBeNull();
    r.sim = stepSim(r.sim, input(r.sim.nowMs, {}));
    const after = bot(r.sim, "posting");
    expect([after.tile, after.next, after.progress]).toEqual([before.tile, before.next, before.progress]);
    expect(after.spot).not.toBeNull();
    expect(after.path.at(-1) ?? after.next).toEqual(spotTile(after.spot));
  });

  it("wanders to another free spot after the stay", () => {
    const r = run();
    const first = bot(r.sim, "loader");
    r.play(first.stayUntilMs - T0 + 16);
    expect(bot(r.sim, "loader").spot).not.toBe(first.spot);
  });

  it("caps a long step at 100 ms of walking", () => {
    const r = run();
    r.play(16, { seo: "working" });
    const from = botPosition(bot(r.sim, "seo"));
    const after = stepSim(r.sim, input(r.sim.nowMs + 10_000, { seo: "working" }));
    expect(gap(from, botPosition(bot(after, "seo")))).toBeCloseTo(0.4, 5);
    expect(after.nowMs).toBe(r.sim.nowMs + 10_000);
  });

  it("starts at most one solo line and one exchange after a long gap", () => {
    const r = run();
    const late = T0 + 600_000;
    const resting = { ...r.sim, bots: r.sim.bots.map((b) => ({ ...b, stayUntilMs: late * 2 })) };
    const after = stepSim(resting, input(late));
    expect(says(after).length).toBeLessThanOrEqual(2);
    expect(after.pending).toHaveLength(1);
    expect(after.nextSoloMs).toBeGreaterThanOrEqual(late + 6000);
    expect(after.nextPairMs).toBeGreaterThanOrEqual(late + 12000);
  });

  it("moves once to the final state after a burst", () => {
    const r = run();
    r.play(16, { seo: "error" });
    expect(bot(r.sim, "seo").bubble?.kind).toBe("error");
    expect(bot(r.sim, "seo").path.at(-1)).toEqual(stand("seo"));
  });
});

describe("banter", () => {
  const exchangeLines = EXCHANGES.flat();

  it("repeats exactly for one seed", () => {
    const a = run(42).play(120_000);
    const b = run(42).play(120_000);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(10);
  });

  it("never gives a bot the same line twice in a row", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const last = new Map<BotId, string>();
      // Coarser steps: only the lines matter here, and this covers 25 minutes.
      for (const line of run(seed, {}, {}, 80).play(300_000)) {
        expect([...SOLO_LINES, ...exchangeLines]).toContain(line.text);
        expect(last.get(line.botId)).not.toBe(line.text);
        last.set(line.botId, line.text);
      }
    }
  });

  it("never says a line that was only just heard", () => {
    for (const seed of [1, 2, 3, 4]) {
      const heard = run(seed, {}, {}, 80).play(600_000);
      heard.forEach((h, i) => {
        expect(h.text).not.toBe(heard[i - 1]?.text);
      });
    }
  });

  it("answers an exchange when the first line ends, for 3.2 s each", () => {
    const heard = run(42).play(120_000);
    const firsts = heard.filter((h) => EXCHANGES.some(([open]) => open === h.text));
    expect(firsts.length).toBeGreaterThan(3);
    for (const first of firsts.filter((h) => h.atMs < T0 + 110_000)) {
      const reply = EXCHANGES.find(([open]) => open === first.text)?.[1];
      const found = heard.find((h) => h.text === reply && h.atMs >= first.atMs + 3200);
      expect(found?.botId).toBeDefined();
      expect(found?.botId).not.toBe(first.botId);
      expect((found?.atMs ?? 0) - first.atMs).toBeLessThan(3200 + 2 * STEP);
    }
    const r = run(42);
    r.play((heard[0]?.atMs ?? 0) - T0);
    expect(bot(r.sim, heard[0]?.botId ?? "loader").bubble?.untilMs).toBe((heard[0]?.atMs ?? 0) + 3200);
  });

  it("keeps busy bots quiet and drops their lines at once", () => {
    const r = run(42);
    const first = r.play(30_000)[0];
    expect(first).toBeDefined();
    const busy: States = { loader: "working", seo: "working", scheduler: "working", manager: "working", posting: "working" };
    const heard = r.play(60_000, busy);
    expect(heard.every((h) => h.botId === "editor" || h.botId === "rvs")).toBe(true);
    expect(r.sim.pending.every((p) => p.botId === "editor" || p.botId === "rvs")).toBe(true);
  });

  it("starts no exchange unless two idle bots are at lounge spots", () => {
    const r = run(3);
    const lone: OfficeSim = {
      ...r.sim,
      bots: r.sim.bots.map((b) => (b.id === "editor" || b.id === "rvs" ? b : { ...b, state: "working" as const, spot: null, tile: stand(b.id), mode: "desk" as const })),
    };
    const busy: States = { loader: "working", seo: "working", scheduler: "working", manager: "working", posting: "working" };
    const walking: OfficeSim = { ...lone, nextPairMs: T0, bots: lone.bots.map((b) => (b.id === "rvs" ? { ...b, mode: "walking" as const, tile: { x: 6, y: 5 } } : b)) };
    const after = stepSim(walking, input(T0 + 16, busy));
    expect(after.pending).toEqual([]);
    expect(after.nextPairMs).toBe(T0);
  });
});

describe("finished bots", () => {
  const done = Object.fromEntries(BOT_IDS.map((id) => [id, "done"])) as States;
  const batch = { batchKey: "a" };

  it.each([1, 7, 42])("chat, wander, react to a drag and keep the dot for 120 s (seed %i)", (seed) => {
    const r = run(seed, done, batch);
    const visited = new Map(r.sim.bots.map((b) => [b.id, new Set([b.spot])]));
    const heard: { botId: BotId; text: string; atMs: number }[] = [];
    for (let i = 0; i < 100; i += 1) {
      heard.push(...r.play(1000, done, batch));
      for (const b of r.sim.bots) visited.get(b.id)?.add(b.spot);
    }
    expect(heard.filter((h) => SOLO_LINES.includes(h.text)).length).toBeGreaterThan(5);
    expect(heard.filter((h) => EXCHANGES.some(([open]) => open === h.text)).length).toBeGreaterThan(2);
    expect([...visited.values()].every((spots) => spots.size > 1)).toBe(true);
    const dragged = r.play(4000, done, { ...batch, dragActive: true });
    expect(dragged.filter((h) => DROP_REACTIONS.includes(h.text))).toHaveLength(3);
    r.play(16_000, done, batch);
    expect(r.sim.bots.every((b) => b.doneDot && b.state === "done")).toBe(true);
    expect(r.sim.bots.every((b) => b.bubble === null || b.bubble.kind === "say")).toBe(true);
  });

  it("goes to the desks when a new batch starts", () => {
    const r = run(7, done, batch);
    r.play(5000, done, batch);
    const working = Object.fromEntries(BOT_IDS.map((id) => [id, "working"])) as States;
    r.play(20_000, working, { batchKey: "b" });
    for (const b of r.sim.bots) expect(b).toMatchObject({ mode: "desk", spot: null, tile: stand(b.id), doneDot: false });
  });

  it("stays quiet and still with reduced motion", () => {
    const still = { ...batch, reducedMotion: true };
    const r = run(7, done, still);
    const spots = r.sim.bots.map((b) => b.spot);
    expect(r.play(120_000, done, { ...still, dragActive: false })).toEqual([]);
    expect(r.sim.bots.map((b) => b.spot)).toEqual(spots);
  });

  it("leaves warning and error bots at their desks", () => {
    const states: States = { ...done, editor: "warning", rvs: "error" };
    const r = run(7, states, batch);
    const heard = r.play(120_000, states, batch);
    expect(heard.some((h) => h.botId === "editor" || h.botId === "rvs")).toBe(false);
    for (const id of ["editor", "rvs"] as const) expect(bot(r.sim, id)).toMatchObject({ mode: "desk", tile: stand(id), spot: null });
  });
});

describe("file drag", () => {
  const drag = { dragActive: true };

  it("says 3 distinct reactions, two at once, and sends the Loader to its stand", () => {
    const r = run(9);
    r.play(7000);
    const heard = r.play(16, {}, drag);
    expect(heard).toHaveLength(2);
    expect(says(r.sim)).toHaveLength(2);
    expect(r.sim.pending).toHaveLength(1);
    heard.push(...r.play(4000, {}, drag));
    const reactions = heard.filter((h) => DROP_REACTIONS.includes(h.text));
    expect(reactions).toHaveLength(3);
    expect(new Set(reactions.map((h) => h.text)).size).toBe(3);
    expect(new Set(reactions.map((h) => h.botId)).size).toBe(3);
    r.play(8000, {}, drag);
    expect(bot(r.sim, "loader")).toMatchObject({ mode: "desk", state: "idle", spot: null, tile: stand("loader") });
  });

  it("rushes the Loader", () => {
    const r = run(9);
    r.play(96, {}, drag);
    const b = bot(r.sim, "loader");
    expect(b.progress + gap(spotTile("sofa-left"), b.tile)).toBeCloseTo(0.384, 5);
  });

  it("sends the Loader back 6 s after the drag ends", () => {
    const r = run(9);
    r.play(5000, {}, drag);
    r.play(16);
    expect(r.sim.loaderReturnAtMs).toBe(T0 + 5016 + 6000);
    r.play(5968);
    expect(bot(r.sim, "loader")).toMatchObject({ mode: "desk", spot: null });
    r.play(32);
    expect(bot(r.sim, "loader").spot).not.toBeNull();
    expect(r.sim.loaderReturnAtMs).toBeNull();
  });

  it("calls a Loader resting after a finished batch, and sends it back with its dot", () => {
    const done: States = { loader: "done" };
    const batch = { batchKey: "a" };
    const r = run(9, done, batch);
    r.play(8000, done, { ...batch, dragActive: true });
    expect(bot(r.sim, "loader")).toMatchObject({ mode: "desk", spot: null, doneDot: true, bubble: null });
    r.play(5900, done, batch);
    expect(bot(r.sim, "loader").spot).toBeNull();
    r.play(12_000, done, batch);
    expect(bot(r.sim, "loader")).toMatchObject({ mode: "lounge", doneDot: true });
  });

  it("cancels the return on a new drag, and forgets it once the Loader has work", () => {
    const r = run(9);
    r.play(3000, {}, drag);
    r.play(2000);
    r.play(16, {}, drag);
    expect(r.sim.loaderReturnAtMs).toBeNull();
    r.play(16);
    r.play(16, { loader: "working" });
    expect(r.sim.loaderReturnAtMs).toBeNull();
    r.play(8000, { loader: "working" });
    expect(bot(r.sim, "loader")).toMatchObject({ mode: "desk", bubble: { kind: "think" } });
  });

  it("asks only idle bots to react", () => {
    const busy: States = { loader: "working", seo: "working", scheduler: "working", manager: "working", posting: "error" };
    const r = run(9, busy);
    const heard = r.play(16, busy, drag);
    expect(heard.map((h) => h.botId).sort()).toEqual(["editor", "rvs"]);
    expect(r.sim.pending).toEqual([]);
  });
});

describe("new batch", () => {
  const managerSays = (r: Run) => bot(r.sim, "manager").bubble?.text === BATCH_LINE;

  it("is announced once when created after load", () => {
    const r = run(7);
    const batch = { batchKey: "b", batchCreatedMs: T0 + 5 };
    const heard = r.play(16, {}, batch);
    expect(heard).toEqual([{ botId: "manager", text: BATCH_LINE, atMs: T0 + 16 }]);
    expect(bot(r.sim, "manager").bubble?.untilMs).toBe(T0 + 16 + 3200);
    expect(r.play(30_000, {}, batch).filter((h) => h.text === BATCH_LINE)).toEqual([]);
  });

  it("stays silent for the first load of an old batch", () => {
    const r = run(7);
    r.play(16, {}, { batchKey: "old", batchCreatedMs: T0 - 1 });
    expect(managerSays(r)).toBe(false);
    const known = run(7, {}, { batchKey: "b", batchCreatedMs: T0 });
    known.play(16, {}, { batchKey: "b", batchCreatedMs: T0 });
    expect(managerSays(known)).toBe(false);
  });

  it.each<BotState>(["done", "warning", "error"])("is not announced once the Manager is %s", (manager) => {
    const r = run(7);
    r.play(16, { manager }, { batchKey: "b", batchCreatedMs: T0 + 5 });
    expect(managerSays(r)).toBe(false);
  });

  it("covers the Manager's state bubble, then gives it back", () => {
    const r = run(7, { manager: "working" });
    const batch = { batchKey: "b", batchCreatedMs: T0 };
    r.play(16, { manager: "working" }, batch);
    expect(managerSays(r)).toBe(true);
    r.play(3200, { manager: "working" }, batch);
    expect(bot(r.sim, "manager").bubble).toMatchObject({ kind: "think" });
  });

  it("ends the older of two other lines to stay within 2", () => {
    const r = run(9);
    r.play(16, {}, { dragActive: true });
    const [older, newer] = says(r.sim);
    r.sim = { ...r.sim, bots: r.sim.bots.map((b) => (b.id === newer?.id && b.bubble !== null ? { ...b, bubble: { ...b.bubble, untilMs: b.bubble.untilMs + 1 } } : b)) };
    if (older?.id === "manager" || newer?.id === "manager") throw new Error("pick a seed where the Manager stays quiet");
    r.play(16, {}, { dragActive: true, batchKey: "b", batchCreatedMs: T0 });
    expect(says(r.sim).map((b) => b.id).sort()).toEqual(["manager", newer?.id].sort());
  });
});

describe("reduced motion", () => {
  const still = { reducedMotion: true };

  it("places bots on their targets at once with no chatter", () => {
    const r = run(7);
    r.play(16, {}, { dragActive: true });
    expect(says(r.sim).length).toBeGreaterThan(0);
    r.sim = stepSim(r.sim, input(r.sim.nowMs + 16, { seo: "working", scheduler: "error" }, { ...still, batchKey: "b", batchCreatedMs: T0 }));
    expect(says(r.sim)).toEqual([]);
    expect(r.sim.pending).toEqual([]);
    expect(bot(r.sim, "seo")).toMatchObject({ tile: stand("seo"), mode: "desk", next: null, bubble: { kind: "think" } });
    expect(bot(r.sim, "scheduler").bubble?.kind).toBe("error");
  });

  it("never wanders or talks, and keeps the 10 s done stay", () => {
    let sim = createSim(7, input(T0, { seo: "working" }, still));
    sim = stepSim(sim, input(T0 + 16, { seo: "done" }, still));
    expect(bot(sim, "seo")).toMatchObject({ mode: "desk", bubble: { kind: "done" } });
    const spots = () => sim.bots.filter((b) => b.id !== "seo").map((b) => b.spot);
    const before = spots();
    for (let now = T0 + 1000; now <= T0 + 60_000; now += 1000) {
      sim = stepSim(sim, input(now, { seo: "done" }, still));
      expect(says(sim)).toEqual([]);
    }
    expect(spots()).toEqual(before);
    expect(bot(sim, "seo")).toMatchObject({ mode: "lounge", doneDot: true, bubble: null });
  });

  it("carries on normally when turned off again", () => {
    const r = run(7);
    r.play(30_000, {}, still);
    expect(r.play(60_000).length).toBeGreaterThan(0);
  });
});

describe("long runs", () => {
  it("is identical for one seed over 120 s", () => {
    const a = run(11);
    const b = run(11);
    a.play(120_000);
    b.play(120_000);
    expect(a.sim).toEqual(b.sim);
  });

  it("holds the rules through state changes, drags and new batches", () => {
    const kinds: readonly BotState[] = ["idle", "working", "done", "warning", "error"];
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const r = run(seed);
      for (let phase = 0; phase < 40; phase += 1) {
        const states = Object.fromEntries(BOT_IDS.map((id, i) => [id, (phase + i * seed) % 3 === 0 ? kinds[(phase * seed + i) % 5] : "idle"])) as States;
        const extra = { dragActive: phase % 4 === 1, batchKey: `b${String(Math.floor(phase / 7))}`, batchCreatedMs: T0 + 1, reducedMotion: phase % 13 === 12 };
        // A change of the motion setting moves bots at once, so only that first step is unchecked.
        r.sim = stepSim(r.sim, input(r.sim.nowMs, states, extra));
        r.play(300 + ((phase * 977) % 5000), states, extra);
      }
    }
  });
});
