import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NODE_SHA256, NODE_URL, NODE_VERSION, NODE_ZIP, nodeZip, unzipArgs } from "../lib/node.mjs";
import { folder } from "./helpers.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");

describe("the Node download", () => {
  it("is one fixed version from nodejs.org", () => {
    expect(NODE_VERSION).toBe("24.24.0");
    expect(NODE_URL).toBe("https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip");
    expect(NODE_SHA256).toBe("97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc");
  });

  it("downloads once, then uses the kept file", async () => {
    const cache = path.join(folder(), "cache");
    let calls = 0;
    const download = async (url, file) => {
      expect(url).toBe(NODE_URL);
      calls += 1;
      writeFileSync(file, "zip");
    };
    const file = await nodeZip(cache, { download, sha256: sha("zip") });
    expect(file).toBe(path.join(cache, NODE_ZIP));
    await nodeZip(cache, { download, sha256: sha("zip") });
    expect(calls).toBe(1);
  });

  it("stops on a wrong download and does not keep it", async () => {
    const cache = folder();
    const download = async (_url, file) => writeFileSync(file, "other");
    await expect(nodeZip(cache, { download, sha256: sha("zip") })).rejects.toThrow(/checksum/);
    expect(existsSync(path.join(cache, NODE_ZIP))).toBe(false);
  });

  it("checks a kept file again, every time", async () => {
    const cache = folder({ [NODE_ZIP]: "changed" });
    const download = async () => expect.unreachable();
    await expect(nodeZip(cache, { download, sha256: sha("zip") })).rejects.toThrow(/checksum/);
    expect(readFileSync(path.join(cache, NODE_ZIP), "utf8")).toBe("changed");
  });

  it("takes only node.exe and its licence out", () => {
    expect(unzipArgs("a.zip", "out")).toEqual(["-xf", "a.zip", "-C", "out", "node-v24.24.0-win-x64/node.exe", "node-v24.24.0-win-x64/LICENSE"]);
  });
});
