import { describe, expect, it } from "vitest";
import { DEFAULT_SCHEDULER, type SchedulerParams } from "@powsy/shared";
import { allocateSlots } from "../src/bots/scheduler.js";
import { addDays, formatLocal, offsetMinutes, weekday, zonedToUtc } from "../src/bots/zonedTime.js";

// Monday 21 Dec 2026, 10:00 in Manila (UTC+8, no DST).
const MON_10_MANILA = new Date("2026-12-21T02:00:00.000Z");
const iso = (d: Date): string => d.toISOString();

function params(p: Partial<SchedulerParams> = {}): SchedulerParams {
  return { ...DEFAULT_SCHEDULER, ...p };
}

describe("zoned time", () => {
  it("converts Manila wall time to UTC", () => {
    expect(iso(zonedToUtc({ year: 2026, month: 12, day: 22, hour: 0, minute: 0 }, "Asia/Manila"))).toBe("2026-12-21T16:00:00.000Z");
    expect(offsetMinutes(MON_10_MANILA, "Asia/Manila")).toBe(480);
    expect(formatLocal(new Date("2026-12-21T16:00:00.000Z"), "Asia/Manila")).toBe("2026-12-22 00:00");
  });

  it("keeps 18:00 at 18:00 across a DST change (New York, 8 Mar 2026)", () => {
    const before = zonedToUtc({ year: 2026, month: 3, day: 7, hour: 18, minute: 0 }, "America/New_York");
    const after = zonedToUtc({ year: 2026, month: 3, day: 8, hour: 18, minute: 0 }, "America/New_York");
    expect(iso(before)).toBe("2026-03-07T23:00:00.000Z");
    expect(iso(after)).toBe("2026-03-08T22:00:00.000Z");
    // 23 hours apart, which adding 86,400,000 ms would have got wrong.
    expect(after.getTime() - before.getTime()).toBe(23 * 3600 * 1000);
  });

  it("moves a time skipped by spring-forward to just after the jump", () => {
    const t = zonedToUtc({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, "America/New_York");
    expect(formatLocal(t, "America/New_York")).toBe("2026-03-08 03:30");
  });

  it("takes the first of a repeated fall-back time", () => {
    const t = zonedToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "America/New_York");
    expect(iso(t)).toBe("2026-11-01T05:30:00.000Z");
  });

  it("steps calendar dates across month and year ends", () => {
    expect(addDays({ year: 2026, month: 12, day: 31 }, 1)).toEqual({ year: 2027, month: 1, day: 1 });
    expect(addDays({ year: 2028, month: 2, day: 28 }, 1)).toEqual({ year: 2028, month: 2, day: 29 });
    expect(weekday({ year: 2026, month: 12, day: 21 })).toBe(1);
  });
});

describe("allocateSlots", () => {
  it("fills today's later slots, then tomorrow's, with a platform stagger", () => {
    const r = allocateSlots(params(), ["a", "b", "c", "d"], ["tiktok", "instagram"], [], MON_10_MANILA);
    const times = r.map((x) => (x.scheduled ? x.times.map((t) => `${t.platform}@${formatLocal(t.at, "Asia/Manila")}`) : []));
    expect(times).toEqual([
      ["tiktok@2026-12-21 12:00", "instagram@2026-12-21 12:10"],
      ["tiktok@2026-12-21 18:00", "instagram@2026-12-21 18:10"],
      ["tiktok@2026-12-22 00:00", "instagram@2026-12-22 00:10"],
      ["tiktok@2026-12-22 12:00", "instagram@2026-12-22 12:10"],
    ]);
    expect(r[0]?.scheduled === true && r[0].times[0]?.localLabel).toBe("Mon 12:00 lunch");
  });

  it("skips a slot that is less than 15 minutes away", () => {
    const r = allocateSlots(params(), ["a"], ["tiktok"], [], new Date("2026-12-21T03:50:00.000Z")); // 11:50
    expect(r[0]?.scheduled === true && formatLocal(r[0].times[0]?.at ?? new Date(0), "Asia/Manila")).toBe("2026-12-21 18:00");
  });

  it("only uses active days", () => {
    // Friday 25 Dec 2026, 20:00 Manila; weekdays only, so next is Monday.
    const r = allocateSlots(params({ activeDays: [1, 2, 3, 4, 5] }), ["a"], ["tiktok"], [], new Date("2026-12-25T12:00:00.000Z"));
    expect(r[0]?.scheduled === true && formatLocal(r[0].times[0]?.at ?? new Date(0), "Asia/Manila")).toBe("2026-12-28 00:00");
  });

  it("uses only the earliest maxPostsPerDay slots per day", () => {
    const r = allocateSlots(params({ maxPostsPerDay: 1 }), ["a", "b"], ["tiktok"], [], MON_10_MANILA);
    // Monday's first slot (00:00) has passed, and only one slot per day is used.
    expect(r.map((x) => (x.scheduled ? formatLocal(x.times[0]?.at ?? new Date(0), "Asia/Manila") : null))).toEqual(["2026-12-22 00:00", "2026-12-23 00:00"]);
  });

  it("counts existing posts against a platform's daily limit", () => {
    const existing = [{ platform: "tiktok" as const, scheduledAtUtc: new Date("2026-12-21T16:00:00.000Z") }]; // Tue 00:00
    const r = allocateSlots(params({ maxPostsPerDay: 1 }), ["a"], ["tiktok"], existing, MON_10_MANILA);
    expect(r[0]?.scheduled === true && formatLocal(r[0].times[0]?.at ?? new Date(0), "Asia/Manila")).toBe("2026-12-23 00:00");
  });

  it("next-open moves past a taken slot", () => {
    const existing = [{ platform: "tiktok" as const, scheduledAtUtc: new Date("2026-12-21T04:00:00.000Z") }]; // Mon 12:00
    const r = allocateSlots(params(), ["a"], ["tiktok"], existing, MON_10_MANILA);
    expect(r[0]?.scheduled === true && formatLocal(r[0].times[0]?.at ?? new Date(0), "Asia/Manila")).toBe("2026-12-21 18:00");
  });

  it("manual leaves the video unscheduled on a collision", () => {
    const existing = [{ platform: "tiktok" as const, scheduledAtUtc: new Date("2026-12-21T04:00:00.000Z") }];
    const r = allocateSlots(params({ collisionStrategy: "manual" }), ["a", "b"], ["tiktok"], existing, MON_10_MANILA);
    expect(r[0]).toEqual({ videoId: "a", scheduled: false, reason: expect.stringContaining("manual") as unknown });
    expect(r[1]?.scheduled).toBe(true);
  });

  it("schedules nothing when no platform is on", () => {
    expect(allocateSlots(params(), ["a"], [], [], MON_10_MANILA)[0]?.scheduled).toBe(false);
  });
});
