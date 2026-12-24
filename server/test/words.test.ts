import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultRepoRoot } from "../src/config.js";

const root = defaultRepoRoot();

const sources = ["client/src", "server/src", "shared/src"].flatMap((folder) =>
  readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|tsx|css)$/.test(file))
    .map((file) => path.join(folder, file)),
);
const files = [...sources, "README.md"];

/** The sign-in commands the app replaced with buttons, and names for the plans that it doesn't use. */
const REMOVED = [
  /run claude\b/i,
  /agy login/i,
  /claude auth logout/i,
  /claude auth login/i,
  /\b(Claude|Google AI) Pro\b/,
  /\bPro (login|account|subscription|quota)\b/,
  /\b(your|Claude|Google AI) subscriptions?\b/i,
];

describe("words", () => {
  it("has files to search", () => {
    expect(sources.length).toBeGreaterThan(50);
  });

  it.each(REMOVED)("says %s nowhere", (phrase) => {
    const found = files.flatMap((file) =>
      readFileSync(path.join(root, file), "utf8")
        .split(/\r?\n/)
        // A line break or Markdown bold must not hide a phrase.
        .join(" ")
        .replaceAll("**", "")
        .match(phrase)
        ? [file]
        : [],
    );
    expect(found).toEqual([]);
  });
});
