import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runtimePackages } from "../lib/lock.mjs";

const lock = {
  "": { name: "root" },
  server: { name: "@powsy/server", dependencies: { "@powsy/shared": "*", a: "^1" }, devDependencies: { tool: "1" } },
  shared: { name: "@powsy/shared", version: "0.2.0", dependencies: { b: "^1" } },
  "node_modules/@powsy/shared": { resolved: "shared", link: true },
  "node_modules/a": { version: "1.0.0", license: "MIT", dependencies: { b: "^2", c: "1" } },
  "node_modules/a/node_modules/b": { version: "2.0.0", license: "ISC", dependencies: { c: "1" } },
  "node_modules/b": { version: "1.0.0", license: "MIT" },
  "node_modules/c": { version: "1.0.0", license: "MIT", dependencies: { a: "^1" } },
  "node_modules/tool": { version: "1.0.0", dev: true },
};

describe("runtimePackages", () => {
  it("follows dependencies the way Node finds them, and no build tools", () => {
    expect(runtimePackages(lock, "server").map((p) => `${p.key} ${p.name}@${p.version}`)).toEqual([
      "node_modules/a a@1.0.0",
      "node_modules/a/node_modules/b b@2.0.0",
      "node_modules/b b@1.0.0",
      "node_modules/c c@1.0.0",
      "shared @powsy/shared@0.2.0",
    ]);
  });

  it("says which packages are Powsy's own and which have install scripts", () => {
    const found = runtimePackages({ ...lock, "node_modules/b": { version: "1.0.0", hasInstallScript: true } }, "server");
    expect(found.filter((p) => p.own).map((p) => p.name)).toEqual(["@powsy/shared"]);
    expect(found.filter((p) => p.hasInstallScript).map((p) => p.key)).toEqual(["node_modules/b"]);
  });

  it("stops when the lock does not have a dependency", () => {
    expect(() => runtimePackages({ server: { dependencies: { gone: "1" } } }, "server")).toThrow(/gone/);
  });

  it("finds what the real app needs in the real lock", () => {
    const real = JSON.parse(readFileSync(new globalThis.URL("../../package-lock.json", import.meta.url), "utf8")).packages;
    const names = runtimePackages(real, "server").map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(["fastify", "zod", "@fastify/static", "@powsy/shared"]));
    expect(names).not.toContain("typescript");
    expect(names).not.toContain("vitest");
    expect(runtimePackages(real, "client").map((p) => p.name)).toEqual(expect.arrayContaining(["react", "react-dom", "@xyflow/react"]));
  });
});
