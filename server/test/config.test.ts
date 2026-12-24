import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultRepoRoot, loadConfig, readAppVersion } from "../src/config.js";

describe("loadConfig", () => {
  const root = path.resolve("/repo");

  it("defaults to loopback, port 4317 and data/ in the repo", () => {
    const c = loadConfig({}, root);
    expect(c.host).toBe("127.0.0.1");
    expect(c.port).toBe(4317);
    expect(c.dataDir).toBe(path.join(root, "data"));
    expect(c.clientDistDir).toBe(path.join(root, "client", "dist"));
  });

  it("accepts a custom port and data folder", () => {
    const c = loadConfig({ POWSY_PORT: "5000", POWSY_DATA_DIR: path.resolve("/tmp/powsy") }, root);
    expect(c.port).toBe(5000);
    expect(c.dataDir).toBe(path.resolve("/tmp/powsy"));
  });

  it("rejects bad ports", () => {
    expect(() => loadConfig({ POWSY_PORT: "80" }, root)).toThrow(/POWSY_PORT/);
    expect(() => loadConfig({ POWSY_PORT: "abc" }, root)).toThrow(/POWSY_PORT/);
  });

  it("needs a full path for the data when a launcher starts it, because the program folder is replaced by updates", () => {
    const folder = path.resolve("/data/powsy");
    expect(loadConfig({ POWSY_DATA_DIR: folder }, root, true).dataDir).toBe(folder);
    for (const env of [{}, { POWSY_DATA_DIR: "" }, { POWSY_DATA_DIR: "  " }, { POWSY_DATA_DIR: "data" }, { POWSY_DATA_DIR: "./data" }]) {
      expect(() => loadConfig(env, root, true)).toThrow(/POWSY_DATA_DIR/);
    }
    expect(loadConfig({ POWSY_DATA_DIR: "data" }, root).dataDir).toBe(path.resolve("data"));
  });
});

describe("readAppVersion", () => {
  it("gives the version in the app's own package file", () => {
    expect(readAppVersion(defaultRepoRoot())).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("does not make one up", () => {
    expect(() => readAppVersion(path.resolve("/no/such/folder"))).toThrow();
  });
});
