import type { AuditFinding } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { findingKeys, sortFindings } from "../src/lib/findings";

const f = (severity: AuditFinding["severity"], message: string): AuditFinding => ({ severity, check: "checkCaptions", message, videoId: null, platform: null });

describe("sortFindings", () => {
  it("orders blocking, then warning, then info, keeping the server's order within each", () => {
    const sorted = sortFindings([f("info", "i1"), f("warning", "w1"), f("blocking", "b1"), f("info", "i2"), f("blocking", "b2")]);
    expect(sorted.map((x) => x.message)).toEqual(["b1", "b2", "w1", "i1", "i2"]);
  });

  it("does not change the input array", () => {
    const input = [f("info", "i1"), f("blocking", "b1")];
    sortFindings(input);
    expect(input.map((x) => x.message)).toEqual(["i1", "b1"]);
  });

  it("returns an empty list for no findings", () => {
    expect(sortFindings([])).toEqual([]);
  });
});

describe("findingKeys", () => {
  it("gives repeated findings distinct keys", () => {
    expect(findingKeys([f("info", "same"), f("info", "same"), f("info", "other")])).toEqual([
      "info|checkCaptions|||same",
      "info|checkCaptions|||same#2",
      "info|checkCaptions|||other",
    ]);
  });
});
