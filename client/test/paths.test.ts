import { describe, expect, it } from "vitest";
import { friendlyMessage } from "../src/lib/issues";
import { getIn, setIn } from "../src/lib/paths";

describe("getIn and setIn", () => {
  const v = { a: { b: [{ time: "00:00" }, { time: "12:00" }] }, n: 1 };

  it("reads nested values", () => {
    expect(getIn(v, "a.b.1.time")).toBe("12:00");
    expect(getIn(v, "a.x.y")).toBeUndefined();
  });

  it("writes without changing the original", () => {
    const next = setIn(v, "a.b.0.time", "25:00");
    expect(getIn(next, "a.b.0.time")).toBe("25:00");
    expect(getIn(v, "a.b.0.time")).toBe("00:00");
    expect(next.a.b[1]).toBe(v.a.b[1]);
    expect(Array.isArray(next.a.b)).toBe(true);
  });
});

describe("friendlyMessage", () => {
  it("words Zod's built-in messages plainly", () => {
    expect(friendlyMessage("Too big: expected number to be <=24")).toBe("Use 24 or less.");
    expect(friendlyMessage("Too small: expected number to be >=-80")).toBe("Use -80 or more.");
    expect(friendlyMessage("Too small: expected string to have >=1 characters")).toBe("This can't be empty.");
    expect(friendlyMessage("Too big: expected string to have <=200 characters")).toBe("Use 200 characters or fewer.");
    expect(friendlyMessage("Invalid input: expected number, received NaN")).toBe("Enter a number.");
    expect(friendlyMessage('Invalid option: expected one of "auto"|"en"')).toBe("Pick one of the options.");
  });

  it("keeps the schemas' own messages", () => {
    expect(friendlyMessage("Use 24-hour time, like 18:00.")).toBe("Use 24-hour time, like 18:00.");
  });
});
