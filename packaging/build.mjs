// Makes the Windows installer, packaging/out/Powsy-Setup-<version>.exe. Windows only.
//   npm run package:windows
import { execFile, execFileSync, spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, cpSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { builtInFonts, checkFonts, copyFonts } from "./lib/fonts.mjs";
import { checkIsccVersion, compressedFiles, findIscc, isccArgs } from "./lib/inno.mjs";
import { NODE_FOLDER, NODE_VERSION, nodeZip, unzipArgs } from "./lib/node.mjs";
import { runtimePackages } from "./lib/lock.mjs";
import { buildNotices } from "./lib/notices.mjs";
import { appArgs, appEnv, copyBuilt, copyPackage, listFiles, npmCiArgs, npmEnv, readyAddress } from "./lib/stage.mjs";
import { compileLauncher } from "./windows/compile.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CACHE = path.join(HERE, "cache");
const OUT = path.join(HERE, "out");
const WORK = path.join(OUT, "work");
const STAGE = path.join(OUT, "stage");
/** Long enough for a first start on a slow PC. */
const WAIT_MS = 90_000;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

async function download(url, file) {
  console.log(`Downloading ${url}`);
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
}

/** Installs what the lock says, in a folder of its own, so that nothing comes from this repo's node_modules. */
function installLibraries(dir) {
  const npm = process.env["npm_execpath"];
  if (!npm) throw new Error("Run this as: npm run package:windows");
  for (const file of ["package.json", "package-lock.json", "client/package.json", "server/package.json", "shared/package.json"]) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  execFileSync(process.execPath, [npm, ...npmCiArgs()], { cwd: dir, env: npmEnv(process.env), stdio: "inherit" });
}

/** The app's own list of fonts, from the built server. */
async function knownFonts() {
  const list = path.join(ROOT, "server", "dist", "fonts", "catalog.js");
  if (!existsSync(list)) throw new Error("The server is not built. Run npm run build first.");
  return (await import(pathToFileURL(list).href)).FONTS;
}

/** The program folder as the installer puts it on a PC. */
async function stage(version, fonts) {
  const zip = await nodeZip(CACHE, { download });
  const tar = path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, unzipArgs(zip, WORK));
  const node = path.join(WORK, NODE_FOLDER);
  mkdirSync(path.join(STAGE, "node"), { recursive: true });
  for (const file of ["node.exe", "LICENSE"]) copyFileSync(path.join(node, file), path.join(STAGE, "node", file));

  const installed = path.join(WORK, "npm");
  console.log("Installing the libraries from package-lock.json");
  installLibraries(installed);

  const lock = readJson(path.join(ROOT, "package-lock.json")).packages;
  const app = path.join(STAGE, "app");
  const server = runtimePackages(lock, "server");
  for (const library of server) {
    if (library.hasInstallScript) throw new Error(`${library.name} runs a script when it is installed.`);
    if (library.own) {
      // Powsy's own shared part, as a real folder under its name.
      const from = path.join(ROOT, library.key);
      const to = path.join(app, "node_modules", ...library.name.split("/"));
      mkdirSync(to, { recursive: true });
      copyFileSync(path.join(from, "package.json"), path.join(to, "package.json"));
      copyBuilt(path.join(from, "dist"), path.join(to, "dist"), path.join(from, "src"));
    } else {
      copyPackage(path.join(installed, library.key), path.join(app, library.key));
    }
  }

  copyBuilt(path.join(ROOT, "server", "dist"), path.join(app, "server", "dist"), path.join(ROOT, "server", "src"));
  // Where fontsDir in server/src/config.ts looks. Without these files, captions are left out.
  const fontsDir = path.join(ROOT, "server", "fonts");
  copyFonts(fontsDir, path.join(app, "server", "fonts"), fonts);
  const page = path.join(ROOT, "client", "dist");
  if (!existsSync(path.join(page, "index.html"))) throw new Error("The page is not built. Run npm run build first.");
  cpSync(page, path.join(app, "client", "dist"), { recursive: true, filter: (source) => !source.endsWith(".map") });
  const about = { name: "powsy-automation-bot", version, private: true, type: "module", license: "SEE LICENSE IN ../LICENSE" };
  writeFileSync(path.join(app, "package.json"), `${JSON.stringify(about, null, 2)}\n`);

  // The server's libraries and the ones the page is built from, each version once.
  const libraries = new Map();
  for (const library of [...server, ...runtimePackages(lock, "client")]) {
    if (!library.own) libraries.set(`${library.name} ${library.version}`, { ...library, dir: path.join(installed, library.key) });
  }
  const items = [...libraries.keys()].sort().map((key) => libraries.get(key));
  items.push({ name: "Node.js", version: NODE_VERSION, license: "MIT, with the licences of its parts", dir: node });
  for (const font of builtInFonts(fonts)) {
    items.push({ name: `${font.name} (caption font)`, license: "SIL Open Font License 1.1", file: path.join(fontsDir, "licences", font.licence) });
  }
  writeFileSync(path.join(STAGE, "THIRD-PARTY-NOTICES.txt"), buildNotices(items, path.join(HERE, "notices")));
  copyFileSync(path.join(ROOT, "LICENSE"), path.join(STAGE, "LICENSE"));

  const launcher = compileLauncher({ outDir: path.join(WORK, "launcher"), version });
  copyFileSync(launcher, path.join(STAGE, "Powsy.exe"));
  console.log(`Staged ${server.length} libraries for the app and notices for ${items.length} parts.`);
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

/**
 * Starts the staged app with the staged Node, from a copy outside the repo so that a missing
 * library is not found in the repo's node_modules.
 */
async function checkStage(fonts) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "powsy-package-check-"));
  let child = null;
  try {
    const copy = path.join(scratch, "program");
    cpSync(STAGE, copy, { recursive: true });
    checkFonts(path.join(copy, "app", "server", "fonts"), fonts);
    const port = await freePort();
    child = spawn(path.join(copy, "node", "node.exe"), appArgs(path.join(copy, "app", "server", "dist", "index.js")), {
      cwd: scratch,
      env: appEnv(process.env, path.join(scratch, "data"), port),
      windowsHide: true,
    });
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (text) => (errors += text));
    const ended = once(child, "exit");
    const address = await new Promise((resolve, reject) => {
      const failed = (why) => reject(new Error(`The staged app ${why}.\n${errors}`));
      const timer = globalThis.setTimeout(() => failed("did not get ready"), WAIT_MS);
      createInterface({ input: child.stdout }).on("line", (line) => {
        const found = readyAddress(line);
        if (found === null) return;
        globalThis.clearTimeout(timer);
        resolve(found);
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        globalThis.clearTimeout(timer);
        failed(`ended with code ${code}`);
      });
    });
    const get = async (route) => {
      const response = await globalThis.fetch(`${address}${route}`, { signal: globalThis.AbortSignal.timeout(WAIT_MS) });
      if (!response.ok) throw new Error(`The staged app answered ${response.status} for ${route}.`);
      return response.text();
    };
    if (!(await get("/")).includes("<div id=\"root\"")) throw new Error("The staged app did not serve the page.");
    if (typeof JSON.parse(await get("/api/session")).token !== "string") throw new Error("The staged app gave no session.");
    // Asked of the app itself, so that a font in the wrong folder is noticed too.
    const listed = JSON.parse(await get("/api/fonts")).fonts;
    const unusable = builtInFonts(fonts).filter(({ id }) => !listed.some((font) => font.id === id && font.builtIn && font.installed));
    if (unusable.length > 0) throw new Error(`The staged app can't use its caption fonts: ${unusable.map((font) => font.name).join(", ")}.`);
    child.stdin.end();
    const [code] = await Promise.race([ended, delay(WAIT_MS, ["none, it is still running"], { ref: false })]);
    if (code !== 0) throw new Error(`The staged app did not close properly: code ${code}.\n${errors}`);
    console.log("The staged app starts, serves the page, has its caption fonts and closes.");
  } finally {
    // Only the process started above.
    if (child !== null && child.exitCode === null && child.signalCode === null) child.kill();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** ISCC ends with a code other than 0 when it is only asked for its help. */
function banner(iscc) {
  return new Promise((resolve) => {
    execFile(iscc, ["/?"], { windowsHide: true }, (_err, stdout, stderr) => resolve(`${stdout}${stderr}`));
  });
}

async function main() {
  if (process.platform !== "win32") throw new Error("The Windows installer can only be made on Windows.");
  const { version } = readJson(path.join(ROOT, "package.json"));
  const iscc = findIscc(process.env, existsSync);
  checkIsccVersion(await banner(iscc));

  // Both are made anew by every build. The downloads are in packaging/cache.
  for (const dir of [WORK, STAGE]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const fonts = await knownFonts();
  await stage(version, fonts);
  await checkStage(fonts);

  console.log("Making the installer");
  const args = isccArgs({ version, stageDir: STAGE, outDir: OUT, rootDir: ROOT, script: path.join(HERE, "windows", "powsy.iss") });
  const log = execFileSync(iscc, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const packed = compressedFiles(log, STAGE);
  const staged = listFiles(STAGE);
  const left = staged.filter((file) => !packed.includes(file));
  if (left.length > 0 || packed.length !== staged.length) {
    throw new Error(`The installer does not hold the staged files: ${packed.length} of ${staged.length}. Missing: ${left.slice(0, 5).join(", ")}`);
  }
  const setup = path.join(OUT, `Powsy-Setup-${version}.exe`);
  writeFileSync(path.join(OUT, `Powsy-Setup-${version}-files.txt`), `${packed.join("\n")}\n`);
  console.log(`Made ${setup} (${(statSync(setup).size / 1024 / 1024).toFixed(1)} MB, ${packed.length} files).`);
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
