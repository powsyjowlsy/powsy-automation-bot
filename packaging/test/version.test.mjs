import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name) => JSON.parse(readFileSync(new globalThis.URL(`../../${name}`, import.meta.url), "utf8"));

describe("the app's version and licence", () => {
  it("is the same in every package file and the lock", () => {
    const { version } = read("package.json");
    const lock = read("package-lock.json");
    expect(lock.version).toBe(version);
    for (const key of ["", "client", "server", "shared"]) {
      expect(read(`${key || "."}/package.json`).version).toBe(version);
      expect(lock.packages[key].version).toBe(version);
    }
  });

  it("points at the licence file", () => {
    expect(read("package.json").license).toBe("SEE LICENSE IN LICENSE");
    expect(read("package-lock.json").packages[""].license).toBe("SEE LICENSE IN LICENSE");
  });
});
