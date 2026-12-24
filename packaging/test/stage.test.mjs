import path from "node:path";
import { describe, expect, it } from "vitest";
import { appArgs, appEnv, copyBuilt, copyPackage, listFiles, npmCiArgs, npmEnv, readyAddress } from "../lib/stage.mjs";
import { folder } from "./helpers.mjs";

describe("copyPackage", () => {
  const copy = (files) => {
    const from = folder(files);
    const to = path.join(folder(), "to");
    copyPackage(from, to);
    return listFiles(to);
  };

  it("copies a package without the packages inside it", () => {
    expect(copy({ "package.json": "{}", "lib/a.js": "", "node_modules/x/index.js": "" })).toEqual(["lib/a.js", "package.json"]);
  });

  it("stops on a compiled part or anything that runs at install", () => {
    expect(() => copy({ "package.json": "{}", "build/x.node": "" })).toThrow(/x\.node/);
    expect(() => copy({ "package.json": "{}", "binding.gyp": "" })).toThrow(/binding\.gyp/);
    for (const script of ["preinstall", "install", "postinstall"]) {
      expect(() => copy({ "package.json": JSON.stringify({ scripts: { [script]: "x" } }) })).toThrow(new RegExp(script));
    }
  });
});

describe("copyBuilt", () => {
  it("copies only the code that the sources still make", () => {
    const root = folder({ "src/a.ts": "", "src/b/c.ts": "", "dist/a.js": "a", "dist/a.js.map": "", "dist/a.d.ts": "", "dist/b/c.js": "c", "dist/old.js": "" });
    const to = path.join(folder(), "to");
    copyBuilt(path.join(root, "dist"), to, path.join(root, "src"));
    expect(listFiles(to)).toEqual(["a.js", "b/c.js"]);
  });

  it("stops when a source has no built file", () => {
    const root = folder({ "src/a.ts": "" });
    expect(() => copyBuilt(path.join(root, "dist"), path.join(root, "to"), path.join(root, "src"))).toThrow(/npm run build/);
  });
});

describe("the programs the build starts", () => {
  it("installs from the lock without running scripts", () => {
    expect(npmCiArgs()).toEqual(["ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"]);
  });

  it("gives npm none of the variables of the npm that runs the build", () => {
    expect(npmEnv({ PATH: "p", npm_config_local_prefix: "x", npm_package_name: "y", NPM_CONFIG_REGISTRY: "r" })).toEqual({ PATH: "p", NPM_CONFIG_REGISTRY: "r" });
  });

  it("starts the app as the launcher does", () => {
    expect(appArgs("index.js")).toEqual(["--disable-warning=ExperimentalWarning", "index.js", "--launcher"]);
    expect(appEnv({ PATH: "p", POWSY_MAX_UPLOAD_MB: "1", Node_Path: "n", NODE_OPTIONS: "o" }, "d", 5000)).toEqual({ PATH: "p", POWSY_DATA_DIR: "d", POWSY_PORT: "5000" });
  });

  it("reads the address from the ready line only", () => {
    expect(readyAddress("POWSY_READY http://127.0.0.1:5000")).toBe("http://127.0.0.1:5000");
    expect(readyAddress("Powsy Automation Bot is running")).toBeNull();
    expect(() => readyAddress("POWSY_READY http://example.org:80")).toThrow(/address/);
  });
});
