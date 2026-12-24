import { ToolsReportSchema, TOOL_IDS, type ToolId, type ToolStatus } from "@powsy/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEngineMonitor, type AccountMonitor } from "../src/engines/detect.js";
import type { InstallTools } from "../src/engines/installTools.js";
import type { RunOptions, RunResult } from "../src/proc/run.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";
import { captionParts, connectionsFor, createHarness, FakeInstallWindows, HOME, installToolsFor, result, type Harness } from "./harness.js";

/*
 * Nothing here starts a program: `windows` only notes what it was asked to open, and
 * `h.missing` says which tools can be found. The engine checks and the server are the real ones.
 */

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "test-token-123";
const WRITE = { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN, "content-type": "application/json" };
const WINGET = "C:\\Apps\\winget.exe";
const PROGRAMS: Readonly<Record<ToolId, readonly string[]>> = { "claude-code": ["claude"], antigravity: ["agy"], ffmpeg: ["ffmpeg", "ffprobe"] };

let h: Harness;
let winget: string | null;
let windows: FakeInstallWindows;
let monitor: AccountMonitor;
let tools: InstallTools;
let app: FastifyInstance;
/** Every program start of the engine checks. */
let started: string[];
/** When set, the engine checks wait for it before they look for a tool. */
let gate: Promise<void> | null;
/** What the engine checks looked for. */
let looked: string[];

const errorOf = (res: LightMyRequestResponse): string => res.json<{ error: string }>().error;
const log = (): string => h.db.prepare("SELECT message FROM bot_log ORDER BY id").all().map((row) => String(row["message"])).join("\n");

function install(tool: string, own: { headers?: Record<string, string>; payload?: unknown } = {}): Promise<LightMyRequestResponse> {
  return app.inject({ method: "POST", url: `/api/tools/${tool}/install`, headers: own.headers ?? WRITE, payload: JSON.stringify(own.payload ?? {}) });
}

async function see(tool: ToolId): Promise<ToolStatus> {
  const res = await app.inject({ method: "GET", url: "/api/tools", headers: { host: HOST } });
  expect(res.statusCode).toBe(200);
  const found = ToolsReportSchema.parse(res.json()).tools.find((t) => t.tool === tool);
  if (found === undefined) throw new Error(`Nothing about ${tool}.`);
  return found;
}

const idle = (tool: ToolId): Promise<void> => expect.poll(async () => (await see(tool)).state).toBe("idle");

beforeEach(async () => {
  h = createHarness();
  winget = WINGET;
  windows = new FakeInstallWindows();
  started = [];
  gate = null;
  looked = [];
  for (const name of ["claude", "agy", "ffmpeg", "ffprobe"]) h.missing.add(name);
  h.claude = () => result({ exitCode: 1, stdout: JSON.stringify({ authMethod: "none" }) });
  h.agy = () => result({ exitCode: 1 });
  h.ffmpeg = () => result({ stdout: "ffmpeg version 9.1" });
  h.probe = () => result({ stdout: "ffprobe version 9.1" });
  const run = (command: string, options: RunOptions): Promise<RunResult> => {
    started.push(`${command} ${options.args.join(" ")}`);
    return h.run(command, options);
  };
  monitor = createEngineMonitor({
    env: {},
    platform: "win32",
    homeDir: HOME,
    findExecutable: async (name) => {
      const found = await h.findExecutable(name);
      looked.push(name);
      await gate;
      return found;
    },
    claudeStart: h.claudeStart,
    run,
    readTextFile: h.readTextFile,
    extraUsage: () => null,
    now: () => h.clock,
  });
  tools = installToolsFor(h, { engines: monitor, findWinget: () => Promise.resolve(winget), openWindow: windows.open });
  app = await buildServer({
    port: PORT,
    db: h.db,
    token: TOKEN,
    clientDistDir: null,
    engines: monitor,
    dataDir: h.dataDir,
    maxUploadBytes: 1024 * 1024,
    run: h.run,
    findExecutable: h.findExecutable,
    now: () => h.clock,
    pipeline: h.pipeline,
    kickWorker: () => undefined,
    ...captionParts(h),
    connections: connectionsFor(h, { engines: monitor }),
    installTools: tools,
  });
  await app.ready();
  await monitor.run({ deep: false });
  started = [];
});

afterEach(async () => {
  tools.stop();
  await app.close();
  vi.restoreAllMocks();
  h.cleanup();
});

describe("who may start an install", () => {
  const opensNothing = async (res: Promise<LightMyRequestResponse>, status: number): Promise<void> => {
    expect((await res).statusCode).toBe(status);
    expect(windows.opened).toEqual([]);
  };

  it.each(["ffprobe", "Gyan.FFmpeg.Essentials", "FFMPEG", "ffmpeg%20--force", "..%2Fffmpeg", "constructor", "__proto__"])("refuses the name %s", (name) => opensNothing(install(name), 404));
  it("refuses a request without the token, or with a wrong one", async () => {
    const { host, origin, "content-type": type } = WRITE;
    const withoutToken = { host, origin, "content-type": type };
    await opensNothing(install("ffmpeg", { headers: withoutToken }), 403);
    await opensNothing(install("ffmpeg", { headers: { ...WRITE, [TOKEN_HEADER]: "nope" } }), 403);
  });
  it("refuses another website, and a request that doesn't say where it is from", async () => {
    const withoutOrigin = { host: HOST, [TOKEN_HEADER]: TOKEN, "content-type": "application/json" };
    await opensNothing(install("ffmpeg", { headers: { ...WRITE, origin: "https://evil.example" } }), 403);
    await opensNothing(install("ffmpeg", { headers: withoutOrigin }), 403);
  });
  it.each([{ id: "Evil.Package" }, { args: ["--silent"] }, ["x"], "x"])("refuses a body with anything in it: %j", (payload) => opensNothing(install("ffmpeg", { payload }), 400));
  it("has no way to install by looking", async () => {
    const res = await app.inject({ method: "GET", url: "/api/tools/ffmpeg/install", headers: { host: HOST } });
    expect(res.statusCode).toBe(404);
    expect(windows.opened).toEqual([]);
  });
});

describe("installing", () => {
  it.each(TOOL_IDS)("opens one window for %s, with only its name and the program it found", async (tool) => {
    const res = await install(tool);
    expect(res.statusCode).toBe(202);
    expect(ToolsReportSchema.parse(res.json()).tools.find((t) => t.tool === tool)).toEqual({ tool, state: "installing", canInstall: true, problem: null });
    expect(windows.opened.map(({ winget: program, tool: name }) => [program, name])).toEqual([[WINGET, tool]]);
  });

  it("lets one of two requests at the same moment through, and tells the other why", async () => {
    const answers = await Promise.all([install("ffmpeg"), install("ffmpeg")]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([202, 409]);
    expect(errorOf(await install("ffmpeg"))).toBe("FFmpeg is already being installed. Finish in its window, or close it, first.");
    const other = await install("claude-code");
    expect(other.statusCode).toBe(409);
    expect(errorOf(other)).toContain("FFmpeg is already being installed.");
    expect(windows.opened).toHaveLength(1);
  });

  it.each(TOOL_IDS)("looks for %s when the window is gone, and shows it at once", async (tool) => {
    await install(tool);
    for (const name of PROGRAMS[tool]) h.missing.delete(name);
    windows.end();
    await idle(tool);
    expect((await see(tool)).problem).toBeNull();
    expect(monitor.latest()?.checks.filter((c) => c.missing === true).map((c) => c.id)).toEqual(
      { "claude-code": ["antigravity", "ffmpeg", "ffprobe"], antigravity: ["claude-installed", "ffmpeg", "ffprobe"], ffmpeg: ["claude-installed", "antigravity"] }[tool],
    );
    // Only questions about versions and sign-ins. No prompt, so no quota.
    expect(started.filter((s) => !/ (-version|auth status|login --status)$/.test(s))).toEqual([]);
    expect(log()).toMatch(/was installed\.$/m);
  });

  it("shows the account as not signed in once its tool is there", async () => {
    await install("claude-code");
    h.missing.delete("claude");
    windows.end();
    await idle("claude-code");
    const res = await app.inject({ method: "GET", url: "/api/connections", headers: { host: HOST } });
    expect(res.json()).toMatchObject({ connections: [{ engine: "claude-cli", state: "not-signed-in" }, { state: "not-installed" }] });
  });

  it("says so when the tool is still not there, and lets the person try again", async () => {
    await install("ffmpeg");
    windows.end();
    await idle("ffmpeg");
    const problem = "FFmpeg was not found after the install window closed. Try again, or install it from the official page.";
    expect(await see("ffmpeg")).toEqual({ tool: "ffmpeg", state: "idle", canInstall: true, problem });
    expect((await see("claude-code")).problem).toBeNull();
    expect(log()).toContain(problem);
    expect((await install("ffmpeg")).statusCode).toBe(202);
    expect((await see("ffmpeg")).problem).toBeNull();
  });

  it("needs both FFmpeg programs", async () => {
    await install("ffmpeg");
    h.missing.delete("ffmpeg");
    windows.end();
    await idle("ffmpeg");
    expect((await see("ffmpeg")).problem).toContain("was not found");
  });

  it("does not trust a check that began before the tool was there", async () => {
    await install("ffmpeg");
    let open = (): void => undefined;
    gate = new Promise((resolve) => (open = resolve));
    looked = [];
    const early = monitor.run({ deep: false });
    await expect.poll(() => looked).toContain("ffprobe");
    h.missing.delete("ffmpeg");
    h.missing.delete("ffprobe");
    windows.end();
    await expect.poll(async () => (await see("ffmpeg")).state).toBe("checking");
    open();
    expect((await early).checks.find((c) => c.id === "ffmpeg")?.missing).toBe(true);
    await idle("ffmpeg");
    expect(monitor.latest()?.checks.find((c) => c.id === "ffmpeg")?.status).toBe("ok");
  });

  it("says so when the window could not be opened", async () => {
    await install("ffmpeg");
    windows.end(new Error("no PowerShell"));
    await idle("ffmpeg");
    expect((await see("ffmpeg")).problem).toBe("The install window could not be opened. Try again, or install it from the official page.");
  });

  it("frees the button when the window can't even be asked for", async () => {
    windows.refuse = new Error("bad path");
    expect((await install("ffmpeg")).statusCode).toBe(500);
    windows.refuse = null;
    expect((await install("ffmpeg")).statusCode).toBe(202);
  });

  it("does not install what is there already, but checks again", async () => {
    h.missing.delete("ffmpeg");
    h.missing.delete("ffprobe");
    const res = await install("ffmpeg");
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toBe("FFmpeg is already installed.");
    expect(windows.opened).toEqual([]);
    expect(monitor.latest()?.checks.find((c) => c.id === "ffmpeg")?.status).toBe("ok");
    expect((await see("ffmpeg")).state).toBe("idle");
  });
});

describe("without winget", () => {
  it("offers no install, and refuses one", async () => {
    winget = null;
    for (const tool of TOOL_IDS) expect((await see(tool)).canInstall).toBe(false);
    const res = await install("ffmpeg");
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toBe("Powsy can't install FFmpeg on this computer. Install it from the official page, then press Check again.");
    expect(windows.opened).toEqual([]);
  });

  it("looking starts no program", async () => {
    await see("ffmpeg");
    expect(started).toEqual([]);
  });
});

describe("closing the app during an install", () => {
  it("lets go of the window at once, checks nothing and opens no other", async () => {
    await install("ffmpeg");
    const before = log();
    tools.stop();
    expect(windows.letGo).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toEqual([]);
    expect(log()).toBe(before);
    const res = await install("claude-code");
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toBe("Powsy is closing.");
    expect(windows.opened).toHaveLength(1);
  });
});
