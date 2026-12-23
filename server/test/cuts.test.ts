import type { KeepRange } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { editedToSourceMs, frameCount, parseSilences, planCuts, QUIET_NOTE, quietCuts, sourceToEditedMs, type CutInput, type Silence } from "../src/editing/cuts.js";

const MEASURED: Silence[] = [
  { startSec: 5.0156, endSec: 7.5 },
  { startSec: 12.0047, endSec: 14.0017 },
];

function plan(over: Partial<CutInput> = {}): ReturnType<typeof planCuts> {
  return planCuts({ durationMs: 20_000, soundMs: over.durationMs ?? 20_000, fps: 30, silences: MEASURED, trim: "normal", minDurationSec: 0.6, startAtMs: 0, ...over });
}

const range = (from: number, to: number): KeepRange => ({ from, to });

describe("reading the silences", () => {
  it("pairs each start with its end, lifts a negative start to 0 and leaves a last one open", () => {
    const stderr = [
      "[silencedetect @ 000001] silence_start: -0.0113",
      "[silencedetect @ 000001] silence_end: 1.5 | silence_duration: 1.5113",
      "frame=  10 fps=0.0",
      "[silencedetect @ 000001] silence_start: 5.0156",
      "[silencedetect @ 000001] silence_end: 7.5 | silence_duration: 2.4844",
      "[silencedetect @ 000001] silence_start: 19.76",
    ].join("\n");
    expect(parseSilences(stderr)).toEqual([
      { startSec: 0, endSec: 1.5 },
      { startSec: 5.0156, endSec: 7.5 },
      { startSec: 19.76, endSec: null },
    ]);
  });
});

describe("planning cuts", () => {
  // normal: 0.10 s padding. 5.1156 s is frame 153.468, so 154; 7.4 s is frame 222.
  // 12.1047 s is frame 363.141, so 364; 13.9017 s is frame 417.051, so 417.
  it("cuts the measured clip", () => {
    expect(plan()).toEqual({ keeps: [range(0, 154), range(222, 364), range(417, 600)], cutCount: 2, cutMs: 4033, note: null });
  });

  // softer: 0.25 s padding. 157.968 to 158, 217.5 to 217, 367.641 to 368, 412.551 to 412.
  it("cuts less when softer, and only stretches twice as long", () => {
    expect(plan({ trim: "softer" }).keeps).toEqual([range(0, 158), range(217, 368), range(412, 600)]);
    // The second stretch is 1.997 s, under twice 1.1 s.
    expect(plan({ trim: "softer", minDurationSec: 1.1 }).keeps).toEqual([range(0, 158), range(217, 600)]);
  });

  it("cuts nothing when off", () => {
    expect(plan({ trim: "off" })).toEqual({ keeps: [range(0, 600)], cutCount: 0, cutMs: 0, note: null });
  });

  it("leaves a stretch shorter than the setting", () => {
    expect(plan({ minDurationSec: 2.2 }).keeps).toEqual([range(0, 154), range(222, 600)]);
  });

  // 306.936 to 307, 444, 726.282 to 727, 834.102 to 834.
  it("counts on the 60 fps grid", () => {
    expect(plan({ fps: 60 }).keeps).toEqual([range(0, 307), range(444, 727), range(834, 1200)]);
  });

  it("keeps no padding against the very start or end of the clip", () => {
    const silences: Silence[] = [
      { startSec: 0, endSec: 2 },
      { startSec: 8, endSec: null },
    ];
    // 1.9 s is frame 57; 8.1 s is frame 243.
    expect(plan({ durationMs: 10_000, silences }).keeps).toEqual([range(57, 243)]);
  });

  it("drops a cut shorter than 6 frames", () => {
    // 5.1 s is frame 153 and 5.25 s is frame 157.5: 4 frames.
    expect(plan({ silences: [{ startSec: 5, endSec: 5.35 }], minDurationSec: 0.1 }).cutCount).toBe(0);
  });

  it("drops the shorter of two cuts that leave under 0.30 s between them", () => {
    const silences: Silence[] = [
      { startSec: 2, endSec: 3 },
      { startSec: 3.05, endSec: 5 },
    ];
    // Cuts 63 to 87 and 95 to 147 leave 8 frames, so the first cut goes.
    expect(plan({ durationMs: 10_000, silences }).keeps).toEqual([range(0, 95), range(147, 300)]);
  });

  it("cuts only the 60 longest of more than 60 quiet stretches", () => {
    const silences: Silence[] = Array.from({ length: 65 }, (_, i) => ({ startSec: i * 3 + 1, endSec: i * 3 + (i < 5 ? 1.7 : 2) }));
    const out = plan({ durationMs: 200_000, silences });
    expect(out.cutCount).toBe(60);
    expect(out.keeps[0]).toEqual(range(0, 483)); // the sixth stretch starts at 16 s, frame 480 + 3
  });

  it("cuts nothing when more than half would go", () => {
    expect(plan({ durationMs: 10_000, silences: [{ startSec: 2, endSec: 9 }] })).toEqual({ keeps: [range(0, 300)], cutCount: 0, cutMs: 0, note: QUIET_NOTE });
    expect(QUIET_NOTE).toBe("Most of this clip is quiet, so nothing was cut.");
  });

  it("cuts nothing when under 1 s would be left", () => {
    // 54 frames; the cut from 18 to 44 leaves 28, more than half but under 30.
    expect(plan({ durationMs: 1800, silences: [{ startSec: 0.5, endSec: 1.567 }] }).note).toBe(QUIET_NOTE);
  });

  it("skips the start of the clip, outside the half rule", () => {
    expect(plan({ startAtMs: 2000 })).toEqual({ keeps: [range(60, 154), range(222, 364), range(417, 600)], cutCount: 3, cutMs: 6033, note: null });
    expect(plan({ startAtMs: 6000 })).toEqual({ keeps: [range(222, 364), range(417, 600)], cutCount: 2, cutMs: 9167, note: null });
    expect(plan({ startAtMs: 15_000, trim: "off" }).keeps).toEqual([range(450, 600)]);
  });

  it("ignores a start that would leave nothing", () => {
    expect(plan({ startAtMs: 30_000, trim: "off" }).keeps).toEqual([range(0, 600)]);
  });

  it("holds its rules for 500 random silence lists", () => {
    let seed = 12345;
    const next = (): number => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 500; run++) {
      const fps = next() < 0.5 ? 30 : 60;
      const durationMs = 1 + Math.floor(next() * 90_000);
      const silences: Silence[] = Array.from({ length: Math.floor(next() * 90) }, () => {
        const startSec = next() * (durationMs / 1000);
        return { startSec, endSec: next() < 0.05 ? null : startSec + next() * 3 };
      });
      const trim = next() < 0.5 ? "normal" : "softer";
      const startAtMs = next() < 0.3 ? Math.floor(next() * 5000) : 0;
      const soundMs = next() < 0.5 ? durationMs : Math.floor(next() * 1.2 * durationMs);
      const out = planCuts({ durationMs, soundMs, fps, silences, trim, minDurationSec: 0.1 + next(), startAtMs });
      const total = frameCount(durationMs, fps);
      let end = 0;
      let kept = 0;
      for (const k of out.keeps) {
        expect(k.from).toBeGreaterThanOrEqual(end);
        expect(k.to).toBeGreaterThan(k.from);
        expect(k.to).toBeLessThanOrEqual(total);
        end = k.to;
        kept += k.to - k.from;
      }
      // Nothing after the end of the sound is ever cut.
      const soundEnd = Math.ceil((soundMs / 1000) * fps - 1e-6);
      if (startAtMs === 0 && soundEnd < total) {
        expect(out.keeps.at(-1)?.to).toBe(total);
        expect(out.keeps.at(-1)?.from).toBeLessThanOrEqual(soundEnd);
      }
      expect(Math.abs(out.cutMs + (kept * 1000) / fps - durationMs)).toBeLessThanOrEqual(1000 / fps + 0.5);
    }
  });
});

describe("moving times between the source and the edited clip", () => {
  const keeps = plan().keeps;

  it("undo each other inside the kept pieces", () => {
    for (const source of [0, 1000, 5000, 7400, 9000, 12_100, 13_900, 19_999]) {
      expect(editedToSourceMs(keeps, 30, sourceToEditedMs(keeps, 30, source))).toBeCloseTo(source, 6);
    }
  });

  it("put a time inside a cut at the start of the next kept piece", () => {
    expect(sourceToEditedMs(keeps, 30, 6000)).toBeCloseTo((154 * 1000) / 30, 6);
    expect(editedToSourceMs(keeps, 30, (154 * 1000) / 30)).toBeCloseTo(7400, 6);
  });

  it("stay inside the clip", () => {
    expect(sourceToEditedMs(keeps, 30, 25_000)).toBeCloseTo((479 * 1000) / 30, 6);
    expect(editedToSourceMs(keeps, 30, 99_000)).toBeCloseTo(20_000, 6);
    expect(editedToSourceMs([], 30, 1234)).toBe(1234);
    expect(sourceToEditedMs([], 30, 1234)).toBe(1234);
  });
});

describe("a plan's quiet cuts", () => {
  it.each([30, 60] as const)("never count the skipped start, at %i fps", (fps) => {
    for (let startAtMs = 300; startAtMs <= 5000; startAtMs += 50) {
      const { keeps, cutCount, cutMs } = plan({ fps, startAtMs, silences: [] });
      const quiet = quietCuts({
        version: 1, mode: "edit", width: 1080, height: 1920, fps, trim: "normal", startAtMs, captions: null, keeps, sourceDurationMs: 20_000, cutCount, cutMs, reason: null,
      });
      expect(quiet, `start at ${startAtMs} ms`).toEqual({ count: 0, ms: 0 });
    }
  });
});

describe("sound that ends before the picture", () => {
  it("keeps the whole picture", () => {
    expect(plan({ soundMs: 3000, silences: [] })).toEqual({ keeps: [range(0, 600)], cutCount: 0, cutMs: 0, note: null });
    expect(plan({ soundMs: null, silences: [] }).keeps).toEqual([range(0, 600)]);
  });

  it("cuts quiet parts within the sound only", () => {
    const silences: Silence[] = [
      { startSec: 1, endSec: 2 },
      { startSec: 4, endSec: null },
    ];
    // 1.1 s is frame 33 and 1.9 s frame 57; 4.1 s is frame 123, and the sound ends at frame 150.
    expect(plan({ soundMs: 5000, silences })).toEqual({ keeps: [range(0, 33), range(57, 123), range(150, 600)], cutCount: 2, cutMs: 1700, note: null });
    expect(plan({ soundMs: 5000, silences: [{ startSec: 4, endSec: 5.01 }] }).keeps).toEqual([range(0, 123), range(150, 600)]);
  });

  it("does not flash a few last frames after a cut", () => {
    const silences: Silence[] = [{ startSec: 18, endSec: null }];
    // The sound ends 0.1 s before the picture: the last 0.3 s stay.
    expect(plan({ soundMs: 19_900, silences }).keeps).toEqual([range(0, 543), range(591, 600)]);
    // Within one frame both end together, so the quiet end goes.
    expect(plan({ soundMs: 19_980, silences }).keeps).toEqual([range(0, 543)]);
  });

  it("judges a mostly quiet clip by its sound", () => {
    expect(plan({ soundMs: 3000, silences: [{ startSec: 0, endSec: null }] })).toEqual({ keeps: [range(0, 600)], cutCount: 0, cutMs: 0, note: QUIET_NOTE });
    expect(plan({ soundMs: 3000, silences: [{ startSec: 1, endSec: null }] }).note).toBe(QUIET_NOTE);
  });

  it("can start past the end of the sound", () => {
    expect(plan({ soundMs: 3000, silences: [], startAtMs: 5000 }).keeps).toEqual([range(150, 600)]);
  });
});

describe("a picture that ends before the sound", () => {
  it("ends the edit, and a quiet part that runs past it is cut to the end", () => {
    expect(plan({ durationMs: 13_000, soundMs: 20_000, silences: [] }).keeps).toEqual([range(0, 390)]);
    expect(plan({ durationMs: 13_000, soundMs: 20_000 }).keeps).toEqual([range(0, 154), range(222, 364)]);
  });
});
