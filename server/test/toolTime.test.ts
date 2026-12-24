import { describe, expect, it } from "vitest";
import { readTime } from "../src/engines/toolTime.js";

describe("readTime", () => {
  it.each([
    ["2027-01-20T10:00:00Z", "2027-01-20T10:00:00.000Z"],
    ["2027-01-20T18:00:00+08:00", "2027-01-20T10:00:00.000Z"],
    ["9999-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999Z"],
    ["0000-01-01T00:00:00Z", "0000-01-01T00:00:00.000Z"],
  ])("reads %s", (text, time) => {
    expect(readTime(text)).toBe(time);
  });

  it.each([null, undefined, 7, "", "soon", "+010000-01-01T00:00:00Z", "-000001-12-31T23:59:59Z", "9999-12-31T23:59:59-01:00"])("gives nothing for %s", (value) => {
    expect(readTime(value)).toBeNull();
  });
});
