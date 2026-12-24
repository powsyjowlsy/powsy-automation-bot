import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildNotices } from "../lib/notices.mjs";
import { folder } from "./helpers.mjs";

describe("buildNotices", () => {
  it("writes name, version, licence and every licence file in full", () => {
    const root = folder({ "a/LICENSE": "Copyright A\r\nfull text\r\n", "a/NOTICE.md": "notice of A", "a/index.js": "code", "b/licence.txt": "Copyright B" });
    const text = buildNotices(
      [
        { name: "a", version: "1.0.0", license: "Apache-2.0", dir: path.join(root, "a") },
        { name: "b", version: "2.0.0", license: "MIT", dir: path.join(root, "b") },
      ],
      path.join(root, "hand"),
    );
    expect(text).toContain("a 1.0.0\nLicence: Apache-2.0");
    expect(text).toContain("Copyright A\nfull text");
    expect(text).toContain("notice of A");
    expect(text).toContain("b 2.0.0\nLicence: MIT");
    expect(text).toContain("Copyright B");
    expect(text).not.toContain("code");
    expect(text).not.toContain("\r");
  });

  it("takes the licence text itself when the item names it", () => {
    const root = folder({ "licences/A-OFL.txt": "Copyright A", "licences/B-OFL.txt": "Copyright B" });
    const text = buildNotices([{ name: "Caption font A", license: "OFL-1.1", file: path.join(root, "licences", "A-OFL.txt") }], root);
    expect(text).toContain("Caption font A\nLicence: OFL-1.1\n\nCopyright A");
    expect(text).not.toContain("Copyright B");
  });

  it("uses a text added by hand when the package has none", () => {
    const root = folder({ "s/index.js": "", "hand/@x__y.txt": "Source: https://example.org\nThe text" });
    expect(buildNotices([{ name: "@x/y", version: "1", license: "MIT", dir: path.join(root, "s") }], path.join(root, "hand"))).toContain("The text");
  });

  it("stops and names every package without a text, a NOTICE file alone included", () => {
    const root = folder({ "a/NOTICE": "only a notice", "b/index.js": "" });
    const items = ["a", "b"].map((name) => ({ name, version: "1", license: "MIT", dir: path.join(root, name) }));
    expect(() => buildNotices(items, path.join(root, "hand"))).toThrow(/a 1.*b 1/s);
  });
});
