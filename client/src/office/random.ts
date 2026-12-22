// Seeded random numbers (mulberry32). The state is passed in and out, never held globally.

export function nextRandom(state: number): { value: number; state: number } {
  const s = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, state: s };
}

/** A cursor over the sequence for one simulation step; read `state()` back when done. */
export interface Dice {
  float: () => number;
  between: (min: number, max: number) => number;
  pick: <T>(items: readonly T[]) => T | undefined;
  state: () => number;
}

export function createDice(seed: number): Dice {
  let state = seed;
  const float = (): number => {
    const step = nextRandom(state);
    state = step.state;
    return step.value;
  };
  return {
    float,
    between: (min, max) => min + float() * (max - min),
    pick: (items) => items[Math.floor(float() * items.length)],
    state: () => state,
  };
}
