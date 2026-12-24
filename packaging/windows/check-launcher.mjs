// Builds the launcher and tries it for real, with a small stand-in for the app, then once
// with the built app. Windows only. Run `npm run build`, then
//   node packaging/windows/check-launcher.mjs [part of a name]
// Set CHECK_SHOTS to a folder to keep pictures of the two small windows.
// The copy that is tried here shows no window and opens no browser.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFile, spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { compileLauncher } from "./compile.mjs";
import { makeIcon } from "./make-icon.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const RANGE = Array.from({ length: 10 }, (_, i) => 4317 + i);

if (process.platform !== "win32") {
  console.log("The launcher is for Windows only. Nothing was checked.");
  process.exit(0);
}

// Spelled out in full: the temp folder can come as a short name such as SOMEON~1.
const scratch = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "powsy-launcher-")));
const nodeCopy = path.join(scratch, "node.exe");
copyFileSync(process.execPath, nodeCopy);
const testExe = compileLauncher({ outDir: path.join(scratch, "build test"), testHooks: true });
const junctions = [];
/** Everything started here, so that nothing is left running when a check fails. */
const started = [];
const appPids = new Set();

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(what, predicate, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = predicate();
    if (value) return value;
    assert.ok(Date.now() < end, `Waited in vain for: ${what}`);
    await delay(50);
  }
}

/** Null when something else has it. */
async function hold(port) {
  const server = createServer();
  server.listen({ port, host: "127.0.0.1", exclusive: true });
  try {
    await once(server, "listening");
  } catch (err) {
    if (err.code === "EADDRINUSE" || err.code === "EACCES") return null;
    throw err;
  }
  return server;
}

async function freePort() {
  const server = await hold(0);
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

/** One installed copy of its own, in a folder with spaces and letters outside English. */
async function layout(name, { plan = {}, port, answers = "", env = {}, realApp = false } = {}) {
  const folder = path.join(scratch, `${name} Ñandú 日本`);
  const program = path.join(folder, "Program Files");
  mkdirSync(path.join(program, "node"), { recursive: true });
  linkSync(nodeCopy, path.join(program, "node", "node.exe"));
  const exe = path.join(program, "Powsy.exe");
  copyFileSync(testExe, exe);
  const app = path.join(program, "app");
  if (realApp) {
    symlinkSync(ROOT, app, "junction");
    junctions.push(app);
  } else {
    mkdirSync(path.join(app, "server", "dist"), { recursive: true });
    writeFileSync(path.join(app, "package.json"), '{ "type": "module" }\n');
    copyFileSync(path.join(HERE, "stand-in-app.mjs"), path.join(app, "server", "dist", "index.js"));
  }

  const data = path.join(folder, "Powsy home", "data");
  const events = path.join(folder, "events.txt");
  const record = path.join(folder, "record.jsonl");
  const own = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(POWSY_|STAND_IN)/i.test(key)));
  const variables = {
    ...own,
    NODE_OPTIONS: "--no-warnings",
    NODE_PATH: folder,
    STAND_IN: JSON.stringify(plan),
    STAND_IN_RECORD: record,
    STAND_IN_PASSED_ON: "yes",
    POWSY_DATA_DIR: data,
    POWSY_TEST_NAME: `${process.pid}.${name}`,
    POWSY_TEST_EVENTS: events,
    POWSY_TEST_ANSWERS: answers,
    ...env,
  };
  if (port !== "range") variables["POWSY_PORT"] = String(port ?? (await freePort()));

  const run = (args = [], more = {}) => {
    const child = spawn(exe, args, { env: { ...variables, ...more }, stdio: "ignore", windowsHide: true });
    started.push(child);
    const done = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    return { child, done };
  };
  const records = () => {
    const all = lines(record).map((line) => JSON.parse(line));
    for (const entry of all) appPids.add(entry.pid);
    return all;
  };
  const seen = (start) => lines(events).filter((line) => line.startsWith(start));
  return {
    folder,
    /** The start of the names that copies of this one use to find each other. */
    instance: `Local\\PowsyAutomationBot.${variables["POWSY_TEST_NAME"]}`,
    data,
    home: path.dirname(data),
    log: path.join(folder, "Powsy home", "logs", "powsy.log"),
    port: Number(variables["POWSY_PORT"]),
    run,
    quit: (more) => run(["--quit"], more).done,
    seen,
    all: () => lines(events),
    starts: () => records().filter((entry) => entry.event === "start"),
    ends: () => records().filter((entry) => entry.event === "end"),
    opened: (count) => until(`${name}: page opened ${count} times`, () => seen("open ").length >= count),
  };
}

/** Sends a Windows message to the launcher's hidden window, as Windows does when someone signs out. */
async function send(pid, messages) {
  const script = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  delegate bool Each(IntPtr w, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder t, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr w, uint m, IntPtr a, IntPtr b, uint f, uint ms, out IntPtr r);
  public static bool Send(uint pid, uint[] m, int[] a) {
    bool found = false;
    EnumWindows(delegate(IntPtr w, IntPtr p) {
      uint owner; GetWindowThreadProcessId(w, out owner);
      StringBuilder title = new StringBuilder(64); GetWindowText(w, title, 64);
      if (owner != pid || title.ToString() != "Powsy background") return true;
      found = true;
      for (int i = 0; i < m.Length; i++) { IntPtr r; SendMessageTimeout(w, m[i], new IntPtr(a[i]), IntPtr.Zero, 0, 20000, out r); }
      return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@
if (-not [W]::Send(${pid}, @(${messages.map(([m]) => m).join(",")}), @(${messages.map(([, a]) => a).join(",")}))) { exit 1 }
`;
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
}
const WM_CLOSE = 0x10;
const WM_QUERYENDSESSION = 0x11;
const WM_ENDSESSION = 0x16;

const gone = (pid) => until(`process ${pid} ended`, () => !isRunning(pid));

const checks = {
  async "a start opens the page once, more starts only open it again, --quit ends everything"() {
    const s = await layout("basic", { plan: { delay: 1500 } });
    // Three at once. Windows decides which of them is first, and the other two end.
    const three = [s.run(), s.run(), s.run()];
    const ended = () => three.filter((r) => r.child.exitCode !== null);
    await until("two of the three starts ended", () => ended().length === 2);
    assert.deepEqual(ended().map((r) => r.child.exitCode), [0, 0]);
    const first = three.find((r) => r.child.exitCode === null);
    await s.opened(1);
    await delay(500);
    assert.deepEqual(s.seen("open "), [`open http://127.0.0.1:${s.port}`]);
    assert.equal(s.seen("window StartingWindow").length, 1);
    assert.equal(s.seen("starting closed").length, 1);

    const [app, ...others] = s.starts();
    assert.equal(others.length, 0);
    assert.deepEqual(app.args, ["--launcher"]);
    assert.ok(app.execArgv.includes("--disable-warning=ExperimentalWarning"), String(app.execArgv));
    assert.equal(app.cwd.toLowerCase(), s.home.toLowerCase());
    assert.equal(app.data, s.data);
    assert.deepEqual(app.nodeVars, []);
    assert.equal(app.passedOn, "yes");

    assert.equal(await s.run().done, 0);
    await s.opened(2);

    const before = s.all().length;
    assert.equal(await s.quit(), 0);
    assert.equal(s.all().length, before, "--quit shows nothing");
    assert.equal(isRunning(first.child.pid), false, "the launcher is gone when --quit returns");
    assert.equal(isRunning(app.pid), false, "the app is gone when --quit returns");
    assert.equal(s.ends().length, 1, "the app was asked to stop");
    const log = readFileSync(s.log, "utf8");
    for (const part of ["Powsy is starting.", "[app] A line before.", "Powsy closed."]) assert.ok(log.includes(part), part);
    assert.match(log, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \[powsy\] /);
    assert.equal(existsSync(path.join(s.data, "logs")), false, "the log is not in the data folder");

    assert.equal(await s.quit(), 0, "nothing is running");
    assert.equal(s.all().length, before);
  },

  async "a start while the copy before is closing takes its place"() {
    const s = await layout("again", { plan: { stopDelay: 4000 } });
    const first = s.run();
    await s.opened(1);
    await send(first.child.pid, [[WM_CLOSE, 0]]);
    await until("the first is closing", () => s.ends().length === 1);
    const second = s.run();
    await s.opened(2);
    assert.equal(await first.done, 0);
    assert.equal(second.child.exitCode, null);
    assert.equal(new Set(s.starts().map((e) => e.pid)).size, 2);
    assert.equal(await s.quit(), 0);
  },

  async "a killed launcher does not leave the app running"() {
    const s = await layout("killed");
    const first = s.run();
    await s.opened(1);
    const [app] = s.starts();
    first.child.kill("SIGKILL");
    await gone(app.pid);
    assert.equal(s.ends().length, 1);
  },

  async "a start gives a message when the app before does not end, and Quit works while it waits"() {
    const s = await layout("never ends", { plan: { mode: "hang" }, answers: "close", env: { POWSY_TEST_WAIT_MS: "1500" } });
    const first = s.run();
    await s.opened(1);
    const [before] = s.starts();
    first.child.kill("SIGKILL");
    await first.done;
    assert.equal(await s.run().done, 1);
    assert.equal(s.starts().length, 1);
    assert.equal(s.seen("message Powsy could not start, because the Powsy that was open before").length, 1);

    const waiting = s.run([], { POWSY_TEST_WAIT_MS: "60000" });
    await until("the start waits", () => s.seen("window StartingWindow").length === 3);
    assert.equal(await s.quit({ POWSY_TEST_QUIT_MS: "1500" }), 1, "the app before still runs");
    assert.equal(await waiting.done, 0);
    assert.equal(s.starts().length, 1);
    process.kill(before.pid);
    await gone(before.pid);
  },

  async "a start at the moment --quit looks whether anything runs still opens Powsy"() {
    const s = await layout("same moment");
    // Holds what --quit holds for a moment, until the start has come far enough to look at it.
    const script = `
$mutex = New-Object System.Threading.Mutex($false, '${s.instance}.Running')
$null = $mutex.WaitOne()
[Console]::Out.WriteLine('held')
$other = $null
while (-not [System.Threading.EventWaitHandle]::TryOpenExisting('${s.instance}.Closing', [ref]$other)) { Start-Sleep -Milliseconds 1 }
Start-Sleep -Milliseconds 100
$mutex.ReleaseMutex()
`;
    const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    started.push(holder);
    await once(holder.stdout, "data");
    s.run();
    await s.opened(1);
    assert.equal(await s.quit(), 0);
  },

  async "--quit says so when something is still running"() {
    const s = await layout("stuck", { plan: { mode: "hang" }, env: { POWSY_TEST_STOP_MS: "60000" } });
    const first = s.run();
    await s.opened(1);
    const [app] = s.starts();
    assert.equal(await s.quit({ POWSY_TEST_QUIT_MS: "1500" }), 1);
    first.child.kill("SIGKILL");
    await first.done;
    assert.equal(await s.quit({ POWSY_TEST_QUIT_MS: "1000" }), 1, "the app alone counts too");
    process.kill(app.pid);
    await gone(app.pid);
    assert.equal(await s.quit(), 0);
  },

  async "--quit is not disturbed by other Node programs that start and end"() {
    const s = await layout("others");
    const end = Date.now() + 6000;
    const others = async () => {
      while (Date.now() < end) await promisify(execFile)(process.execPath, ["-e", "0"], { windowsHide: true });
    };
    const quits = async () => {
      while (Date.now() < end) assert.equal(await s.quit(), 0);
    };
    await Promise.all([others(), others(), quits()]);
  },

  async "an app that does not stop is ended"() {
    const s = await layout("hang", { plan: { mode: "hang" }, env: { POWSY_TEST_STOP_MS: "1500" } });
    s.run();
    await s.opened(1);
    assert.equal(await s.quit(), 0);
    assert.equal(isRunning(s.starts()[0].pid), false);
    assert.ok(readFileSync(s.log, "utf8").includes("did not close in time"));
  },

  async "an app that fails gives a message with the log, and no second try"() {
    const shots = process.env["CHECK_SHOTS"];
    const s = await layout("fails", { plan: { mode: "fail" }, answers: "action", env: shots ? { POWSY_TEST_SHOTS: shots } : {} });
    assert.equal(await s.run().done, 1);
    assert.equal(s.starts().length, 1);
    assert.equal(s.seen("open ").length, 0);
    assert.deepEqual(s.seen("message "), ["message Powsy could not start. The log says why."]);
    assert.deepEqual(s.seen("showlog "), [`showlog ${s.log}`]);
    assert.ok(readFileSync(s.log, "utf8").includes("[app error] The stand-in was told to fail."));
  },

  async "a missing Node gives the same message"() {
    const s = await layout("nonode", { answers: "close" });
    rmSync(path.join(s.folder, "Program Files", "node", "node.exe"));
    assert.equal(await s.run().done, 1);
    assert.equal(s.seen("message Powsy could not start.").length, 1);
    assert.equal(s.seen("showlog ").length, 0);
  },

  async "only the app's own address is opened"() {
    const s = await layout("address", { plan: { mode: "badready" }, answers: "close" });
    assert.equal(await s.run().done, 1);
    assert.equal(s.seen("open ").length, 0);
    assert.equal(s.seen("message Powsy could not start.").length, 1);
    await gone(s.starts()[0].pid);
  },

  async "an app that stops later is opened again only when asked"() {
    const s = await layout("stops", { plan: { mode: "die" }, answers: "action,close" });
    assert.equal(await s.run().done, 0);
    assert.equal(s.starts().length, 2);
    assert.equal(s.seen("open ").length, 2);
    assert.equal(s.seen("message Powsy stopped.").length, 2);
  },

  async "a lot of output stops nothing and the log stays small"() {
    const s = await layout("big", { plan: { mode: "big" } });
    s.run();
    await s.opened(1);
    assert.equal(await s.quit(), 0);
    assert.equal(s.ends().length, 1);
    const older = s.log.replace("powsy.log", "powsy.old.log");
    for (const file of [s.log, older]) {
      const { size } = statSync(file);
      assert.ok(size <= 2 * 1024 * 1024, `${file} has ${size} bytes`);
    }
    assert.ok(statSync(older).size > 1024 * 1024);
  },

  async "signing out of Windows closes the app, a cancelled sign-out does not"() {
    const s = await layout("signout");
    const first = s.run();
    await s.opened(1);
    await send(first.child.pid, [[WM_QUERYENDSESSION, 0], [WM_ENDSESSION, 0]]);
    assert.equal(s.ends().length, 0);
    assert.equal(first.child.exitCode, null);
    await send(first.child.pid, [[WM_QUERYENDSESSION, 0], [WM_ENDSESSION, 1]]);
    assert.equal(await first.done, 0);
    await gone(s.starts()[0].pid);
    assert.equal(s.ends().length, 1);
  },
};

/** These use the real range of ports, so they run one after the other. */
const portChecks = {
  async "the first free port from 4317 is used, and the next one when the app finds it taken"() {
    const other = await hold(4317);
    try {
      const s = await layout("range", { plan: { mode: "taken", times: 2 }, port: "range" });
      s.run();
      await s.opened(1);
      const ports = s.starts().map((entry) => entry.port);
      assert.equal(ports.length, 3);
      assert.ok(ports.every((port, i) => RANGE.includes(port) && port > (i ? ports[i - 1] : 4317)), String(ports));
      assert.deepEqual(s.seen("open "), [`open http://127.0.0.1:${ports[2]}`]);
      assert.equal(await s.quit(), 0);
    } finally {
      other?.close();
    }
  },

  async "a start after the launcher was killed waits until the app before is gone"() {
    const s = await layout("after a kill", { plan: { stopDelay: 4000 }, port: "range" });
    const first = s.run();
    await s.opened(1);
    const [before] = s.starts();
    first.child.kill("SIGKILL");
    await first.done;
    const second = s.run();
    // Both have the same data, so two of them may never run at the same moment.
    await until("the second app started", () => s.starts().length === 2);
    assert.equal(isRunning(before.pid), false, "the app before is gone when the next one starts");
    await s.opened(2);
    assert.equal(s.seen("window StartingWindow").length, 2, "one small window for each start");
    assert.equal(second.child.exitCode, null);
    assert.equal(await s.quit(), 0);
  },

  async "a set port that is taken gives a message, and no other port is tried"() {
    const other = await hold(0);
    try {
      const { port } = other.address();
      const s = await layout("fixed", { port, answers: "close" });
      assert.equal(await s.run().done, 1);
      assert.equal(s.starts().length, 0);
      assert.equal(s.seen(`message Powsy could not start, because port ${port} `).length, 1);
    } finally {
      other.close();
    }
  },

  async "no free port gives a message"() {
    const others = await Promise.all(RANGE.map(hold));
    try {
      const s = await layout("full", { port: "range", answers: "close" });
      assert.equal(await s.run().done, 1);
      assert.equal(s.starts().length, 0);
      assert.equal(s.seen("message Powsy could not start, because other programs").length, 1);
    } finally {
      for (const other of others) other?.close();
    }
  },

  async "the built app starts, answers and closes"() {
    assert.ok(existsSync(path.join(ROOT, "server", "dist", "index.js")), "Run `npm run build` first.");
    const probe = await hold(4318);
    assert.ok(probe, "Port 4318 is in use. Close the test copy that has it.");
    probe.close();
    // Stand-ins for the tools, and an empty home, so nothing real is asked anything.
    const bin = path.join(scratch, "bin");
    const home = path.join(scratch, "home");
    mkdirSync(bin);
    mkdirSync(home);
    for (const name of ["claude", "agy", "ffmpeg", "ffprobe"]) linkSync(nodeCopy, path.join(bin, `${name}.exe`));
    const env = { PATH: bin, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home };
    for (const key of Object.keys(process.env)) if (key.toUpperCase() === "PATH" && key !== "PATH") env[key] = undefined;
    const s = await layout("real", { port: 4318, realApp: true, env });
    s.run();
    await until("the real app is ready", () => s.seen("open ").length === 1, 60_000);
    const url = "http://127.0.0.1:4318";
    assert.match(await (await globalThis.fetch(url)).text(), /<title>Powsy Automation Bot<\/title>/);
    assert.equal((await (await globalThis.fetch(`${url}/api/session`)).json()).app, "Powsy Automation Bot");
    assert.equal(await s.quit(), 0);
    const database = path.join(s.data, "powsy.sqlite");
    assert.ok(existsSync(database));
    assert.equal(existsSync(`${database}-wal`), false, "the database was closed properly");
    const after = await hold(4318);
    assert.ok(after, "the port is free again");
    after.close();
  },
};

/** Longer than any check needs, `--quit` with its 75 seconds included. */
const CHECK_LIMIT = 120_000;
const failed = [];
const wanted = process.argv[2] ?? "";

async function check(name, run) {
  if (!name.includes(wanted)) return;
  const from = Date.now();
  try {
    const tooLong = delay(CHECK_LIMIT, undefined, { ref: false }).then(() => {
      throw new Error("The check did not end in time.");
    });
    await Promise.race([run(), tooLong]);
    console.log(`ok   ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
  } catch (err) {
    failed.push(name);
    console.log(`FAIL ${name}\n${err.stack}`);
  }
}

function cleanUp() {
  for (const child of started) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  for (const pid of appPids) if (isRunning(pid)) process.kill(pid);
  // The links go first and by themselves, so that deleting the folder can never reach into the repo.
  for (const junction of junctions) rmdirSync(junction);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}

try {
  await check("the icon is the one the script draws", () => {
    assert.ok(makeIcon().equals(readFileSync(path.join(HERE, "powsy.ico"))), "Run make-icon.mjs and commit powsy.ico.");
  });
  await check("the copy people get has nothing of the test copy in it", () => {
    const release = readFileSync(compileLauncher({ outDir: path.join(scratch, "build"), version: "1.2.3" }));
    for (const encoding of ["utf16le", "utf8"]) {
      assert.equal(release.indexOf(Buffer.from("POWSY_TEST", encoding)), -1);
      assert.notEqual(readFileSync(testExe).indexOf(Buffer.from("POWSY_TEST_", "utf16le")), -1);
    }
  });
  await Promise.all([
    (async () => {
      for (const [name, run] of Object.entries(portChecks)) await check(name, run);
    })(),
    ...Object.entries(checks).map(([name, run]) => check(name, run)),
  ]);
} finally {
  cleanUp();
}

console.log(failed.length === 0 ? "The launcher passed." : `${failed.length} checks failed.`);
process.exitCode = failed.length === 0 ? 0 : 1;
