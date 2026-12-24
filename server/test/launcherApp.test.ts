import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type AddressInfo, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { EXIT_FAILED, EXIT_PORT_TAKEN, READY_PREFIX } from "../src/proc/launcher.js";
import { APP_NAME } from "../src/server.js";
import { makeStandIn, removeStandInFolder } from "./standIn.js";

/*
 * Starts the whole app as a launcher does: a real process with pipes. Stand-ins for all
 * four tools come first on its PATH. An empty PATH would not do, because the app then looks
 * where the installers put the real ones.
 */

const TOOLS = ["claude", "agy", "ffmpeg", "ffprobe"];
const ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
/** Starting takes seconds on a busy machine. */
const SLOW = 120_000;
const WAIT = { timeout: 40_000, interval: 50 };

async function listenOn(port: number): Promise<Server> {
  const server = createServer();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

async function closed(server: Server): Promise<void> {
  server.close();
  await once(server, "close");
}

async function freePort(): Promise<number> {
  const server = await listenOn(0);
  const { port } = server.address() as AddressInfo;
  await closed(server);
  return port;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // Sends nothing, only asks.
    return true;
  } catch {
    return false;
  }
}

interface RunningApp {
  readonly child: ChildProcessWithoutNullStreams;
  readonly port: number;
  /** The folder it was started in. */
  readonly folder: string;
  readonly database: string;
  /** Null while it runs, or when something killed it. */
  readonly exitCode: () => number | null;
  readonly stdout: () => string;
  readonly stderr: () => string;
}

describe("the app, started by a launcher", () => {
  let dir: string;
  let bin: string;
  const apps: RunningApp[] = [];
  const servers: Server[] = [];

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "powsy-launched-"));
    bin = path.join(dir, "bin");
    for (const name of TOOLS) makeStandIn(bin, name);
  }, SLOW);
  afterEach(async () => {
    for (const { child } of apps.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill("SIGKILL");
      await once(child, "exit");
    }
    for (const server of servers.splice(0)) await closed(server);
  });
  afterAll(() => {
    removeStandInFolder(dir);
  });

  /** `prepare` gets the folder the app will start in. */
  async function start({ port, dataDir, prepare }: { port?: number; dataDir?: string; prepare?: (folder: string) => void } = {}): Promise<RunningApp> {
    const folder = mkdtempSync(path.join(dir, "app-"));
    const home = path.join(folder, "home");
    mkdirSync(home);
    prepare?.(folder);
    const replaced = new Set(["PATH", "NODE_OPTIONS", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "POWSY_PORT", "POWSY_DATA_DIR"]);
    const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !replaced.has(name.toUpperCase())));
    const usedPort = port ?? (await freePort());
    const data = dataDir ?? path.join(folder, "data");
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", TSX, ENTRY, "--launcher"], {
      cwd: folder,
      env: { ...own, PATH: bin, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, POWSY_PORT: String(usedPort), POWSY_DATA_DIR: data },
      stdio: "pipe",
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    const app: RunningApp = {
      child,
      port: usedPort,
      folder,
      database: path.resolve(folder, data, "powsy.sqlite"),
      exitCode: () => child.exitCode,
      stdout: () => stdout,
      stderr: () => stderr,
    };
    apps.push(app);
    return app;
  }

  const readyLines = (app: RunningApp): string[] =>
    app
      .stdout()
      .split(/\r?\n/)
      .filter((line) => line.startsWith(READY_PREFIX));

  const isReady = (app: RunningApp): Promise<void> =>
    vi.waitFor(() => {
      expect(readyLines(app), app.stderr()).toHaveLength(1);
    }, WAIT);

  const hasEnded = (app: RunningApp): Promise<void> =>
    vi.waitFor(() => {
      expect(app.child.exitCode ?? app.child.signalCode, "the app still runs").not.toBeNull();
    }, WAIT);

  /** SQLite removes its side file only when the database was closed properly. */
  function expectDatabaseClosed(app: RunningApp): void {
    expect(existsSync(app.database)).toBe(true);
    expect(existsSync(`${app.database}-wal`)).toBe(false);
  }

  async function expectPortFree(app: RunningApp): Promise<void> {
    servers.push(await listenOn(app.port));
  }

  it("says when it is ready, answers, and closes when its input ends", { timeout: SLOW }, async () => {
    const app = await start();
    await isReady(app);
    expect(readyLines(app)).toEqual([`${READY_PREFIX} http://127.0.0.1:${app.port}`]);
    expect(app.stdout()).toContain(`${APP_NAME} is running at`);

    const url = `http://127.0.0.1:${app.port}`;
    expect(await (await fetch(`${url}/api/session`)).json()).toMatchObject({ app: APP_NAME });
    // The tools it found are the stand-ins, so nothing real was started.
    const { checks } = z.object({ checks: z.array(z.object({ id: z.string(), detail: z.string() })) }).parse(await (await fetch(`${url}/api/engines`)).json());
    expect(checks.find((c) => c.id === "claude-installed")?.detail).toContain(bin);

    app.child.stdin.write("this is ignored\n");
    app.child.stdin.end();
    await hasEnded(app);
    expect(app.exitCode()).toBe(0);
    expectDatabaseClosed(app);
    await expectPortFree(app);
  });

  it("closes when its input ends while it is still starting, and leaves no tool behind", { timeout: SLOW }, async () => {
    // The stand-in for Claude is Node, so asked for "auth status" it runs this file, and gives no answer.
    const app = await start({
      prepare: (folder) => {
        writeFileSync(path.join(folder, "auth"), 'require("node:fs").writeFileSync("asked", process.pid + "\\n"); setTimeout(() => {}, 15000);');
      },
    });
    const asked = path.join(app.folder, "asked");
    await vi.waitFor(() => {
      expect(existsSync(asked) && readFileSync(asked, "utf8").endsWith("\n"), app.stderr()).toBe(true);
    }, WAIT);
    const tool = Number(readFileSync(asked, "utf8"));
    expect(isRunning(tool)).toBe(true);

    const from = Date.now();
    app.child.stdin.end();
    await hasEnded(app);
    expect(Date.now() - from).toBeLessThan(10_000); // It did not wait for the tool.
    expect(app.exitCode()).toBe(0);
    expect(app.stdout()).toBe(""); // It never got as far as listening.
    expectDatabaseClosed(app);
    await vi.waitFor(() => {
      expect(isRunning(tool)).toBe(false);
    }, 5_000);
  });

  it("closes properly when the launcher is gone and all three pipes break at once", { timeout: SLOW }, async () => {
    const app = await start();
    await isReady(app);
    app.child.stdout.destroy();
    app.child.stderr.destroy();
    app.child.stdin.destroy();
    await hasEnded(app);
    expect(app.exitCode()).toBe(0);
    expectDatabaseClosed(app);
    await expectPortFree(app);
  });

  it("goes on when nobody reads what it prints", { timeout: SLOW }, async () => {
    const app = await start();
    app.child.stdout.destroy();
    app.child.stderr.destroy();
    // It prints several lines when it is ready. The first failed one must not end it.
    await vi.waitFor(async () => {
      expect((await fetch(`http://127.0.0.1:${app.port}/api/session`)).status).toBe(200);
    }, WAIT);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(app.exitCode()).toBeNull();

    app.child.stdin.end();
    await hasEnded(app);
    expect(app.exitCode()).toBe(0);
    expectDatabaseClosed(app);
  });

  it("ends with its own code and one plain line when the port is taken, although its input is still open", { timeout: SLOW }, async () => {
    const other = await listenOn(0);
    servers.push(other);
    const app = await start({ port: (other.address() as AddressInfo).port });
    await hasEnded(app);
    expect(app.exitCode()).toBe(EXIT_PORT_TAKEN);
    expect(app.stderr().trim()).toMatch(new RegExp(`^[^\\n]*port ${app.port}[^\\n]*$`));
    expect(app.stdout()).toBe("");
    expectDatabaseClosed(app);
  });

  it("does not start without a full path for the data", { timeout: SLOW }, async () => {
    const app = await start({ dataDir: "data" });
    await hasEnded(app);
    expect(app.exitCode()).toBe(EXIT_FAILED);
    expect(app.stderr().trim()).toMatch(/^[^\n]*POWSY_DATA_DIR[^\n]*$/);
    expect(existsSync(app.database)).toBe(false);
  });
});
