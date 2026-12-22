import { describe, expect, it } from "vitest";
import { createDice, nextRandom } from "../src/office/random";

function sequence(seed: number, n: number): number[] {
  let state = seed;
  return Array.from({ length: n }, () => {
    const step = nextRandom(state);
    state = step.state;
    return step.value;
  });
}

describe("nextRandom", () => {
  it("gives the mulberry32 sequence for a fixed seed", () => {
    const first = sequence(1, 3);
    expect(first).toEqual(sequence(1, 3));
    expect(first[0]).toBeCloseTo(0.6270739405881613, 12);
    expect(first).not.toEqual(sequence(2, 3));
  });

  it("stays in [0, 1)", () => {
    for (const value of sequence(Date.UTC(2026, 11, 22), 2000)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("createDice", () => {
  it("threads the state through", () => {
    const dice = createDice(1);
    expect([dice.float(), dice.float()]).toEqual(sequence(1, 2));
    expect(createDice(dice.state()).float()).toBe(sequence(1, 3)[2]);
  });

  it("picks within bounds", () => {
    const dice = createDice(5);
    for (let i = 0; i < 200; i += 1) {
      const n = dice.between(6000, 10000);
      expect(n).toBeGreaterThanOrEqual(6000);
      expect(n).toBeLessThan(10000);
      expect(["a", "b"]).toContain(dice.pick(["a", "b"]));
    }
    expect(dice.pick<string>([])).toBeUndefined();
  });
});
