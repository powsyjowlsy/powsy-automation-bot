import { SchedulerParamsSchema, DEFAULT_SCHEDULER } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { clearFieldError, issuesFromZod, toFieldErrors } from "../src/lib/issues";

describe("toFieldErrors", () => {
  it("keys each message by its dotted path and keeps the first per path", () => {
    expect(
      toFieldErrors([
        { path: "dailySlots.0.time", message: "Use 24-hour time, like 18:00." },
        { path: "dailySlots.0.time", message: "second" },
        { path: "timezone", message: "Unknown time zone." },
      ]),
    ).toEqual({ "dailySlots.0.time": "Use 24-hour time, like 18:00.", timezone: "Unknown time zone." });
  });

  it("returns an empty map for no issues", () => {
    expect(toFieldErrors(undefined)).toEqual({});
  });
});

describe("issuesFromZod", () => {
  it("uses the same dotted path the server sends", () => {
    const bad = { ...DEFAULT_SCHEDULER, dailySlots: [{ time: "25:00", label: "late" }] };
    const result = SchedulerParamsSchema.safeParse(bad);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(issuesFromZod(result.error)).toEqual([{ path: "dailySlots.0.time", message: "Use 24-hour time, like 18:00." }]);
  });
});

describe("clearFieldError", () => {
  const errors = {
    "dailySlots.0.time": "a",
    "dailySlots.0.label": "b",
    dailySlots: "Two slots have the same time.",
    "dailySlots.1.time": "c",
    timezone: "d",
  };

  it("clears the field, its children and the groups that contain it", () => {
    expect(clearFieldError(errors, "dailySlots.0")).toEqual({ "dailySlots.1.time": "c", timezone: "d" });
  });

  it("leaves siblings alone", () => {
    expect(clearFieldError(errors, "timezone")).toEqual({
      "dailySlots.0.time": "a",
      "dailySlots.0.label": "b",
      dailySlots: "Two slots have the same time.",
      "dailySlots.1.time": "c",
    });
  });

  it("returns the same object when nothing changes", () => {
    expect(clearFieldError(errors, "maxPostsPerDay")).toBe(errors);
  });
});
