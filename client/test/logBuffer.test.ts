import type { PipelineEvent } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { MAX_LOG_LINES, lastLogId, mergeEvents } from "../src/lib/logBuffer";

function ev(id: number): PipelineEvent {
  return { id, at: "2026-12-21T10:00:00.000Z", bot: "system", kind: "progress", level: "info", message: `line ${String(id)}`, videoId: null };
}

describe("mergeEvents", () => {
  it("adds new lines in id order and drops repeats", () => {
    const merged = mergeEvents([ev(1), ev(3)], [ev(3), ev(2), ev(4), ev(2)]);
    expect(merged.map((e) => e.id)).toEqual([1, 2, 3, 4]);
  });

  it("keeps only the newest 500 lines", () => {
    const many = Array.from({ length: 600 }, (_, i) => ev(i + 1));
    const merged = mergeEvents([], many);
    expect(MAX_LOG_LINES).toBe(500);
    expect(merged).toHaveLength(500);
    expect(merged[0]?.id).toBe(101);
    expect(merged.at(-1)?.id).toBe(600);
  });

  it("returns the same array when nothing is new", () => {
    const current = [ev(1), ev(2)];
    expect(mergeEvents(current, [ev(2)])).toBe(current);
    expect(mergeEvents(current, [])).toBe(current);
  });
});

describe("lastLogId", () => {
  it("is the highest id, or 0 when empty", () => {
    expect(lastLogId([ev(4), ev(9)])).toBe(9);
    expect(lastLogId([])).toBe(0);
  });
});
