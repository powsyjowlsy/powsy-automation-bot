// Puts the files of the installed app together, and says how to start the programs for it.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const AT_INSTALL = ["preinstall", "install", "postinstall"];

/** Every file under `dir`, as paths from it with "/". */
export function listFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/**
 * Copies one library without the ones inside it, which are copied on their own. Stops on
 * anything that would have to be built or run for this PC.
 */
export function copyPackage(from, to) {
  cpSync(from, to, { recursive: true, filter: (source) => source === from || path.basename(source) !== "node_modules" });
  for (const file of listFiles(to)) {
    if (file.endsWith(".node") || path.posix.basename(file) === "binding.gyp") {
      throw new Error(`${from} has a part that is built for one kind of PC: ${file}`);
    }
  }
  const scripts = JSON.parse(readFileSync(path.join(to, "package.json"), "utf8")).scripts ?? {};
  const found = AT_INSTALL.filter((name) => name in scripts);
  if (found.length > 0) throw new Error(`${from} runs a script when it is installed: ${found.join(", ")}`);
}

/** The .js files that `srcDir` still makes. The build leaves those of removed sources behind. */
export function copyBuilt(distDir, to, srcDir) {
  for (const source of listFiles(srcDir)) {
    if (!source.endsWith(".ts") || source.endsWith(".d.ts")) continue;
    const name = source.replace(/\.ts$/, ".js");
    const built = path.join(distDir, name);
    if (!existsSync(built)) throw new Error(`${built} is missing. Run npm run build first.`);
    mkdirSync(path.dirname(path.join(to, name)), { recursive: true });
    copyFileSync(built, path.join(to, name));
  }
}

export function npmCiArgs() {
  return ["ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"];
}

/** `npm run` tells every program it starts about this repo. The npm in the staging folder must not hear it. */
export function npmEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith("NPM_") || !key.startsWith("npm_")));
}

/** The same start as in windows/AppProcess.cs. */
export function appArgs(entry) {
  return ["--disable-warning=ExperimentalWarning", entry, "--launcher"];
}

/** Nothing of this PC's own settings for Powsy or Node, only the scratch folder and port. */
export function appEnv(env, dataDir, port) {
  const own = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(POWSY_|NODE_PATH$|NODE_OPTIONS$)/i.test(key)));
  return { ...own, POWSY_DATA_DIR: dataDir, POWSY_PORT: String(port) };
}

/** The address in the app's "ready" line, or null for any other line. */
export function readyAddress(line) {
  if (!line.startsWith("POWSY_READY ")) return null;
  const address = line.slice("POWSY_READY ".length).trim();
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(address)) throw new Error(`The app gave an unexpected address: ${address}`);
  return address;
}
