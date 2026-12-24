import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { ConnectionsReportSchema, DEFAULT_LOADER, DEFAULT_MANAGER, type Connection, type ConnectionsReport, type EngineId } from "@powsy/shared";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quotaCheckDir } from "../src/config.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import type { ClaudeUsage } from "../src/engines/claudeUsage.js";
import type { Connections } from "../src/engines/connections.js";
import { createEngineMonitor, type AccountMonitor } from "../src/engines/detect.js";
import { logEngineReport } from "../src/engines/logReport.js";
import { ingestUpload } from "../src/media/upload.js";
import { afterEngineCheck } from "../src/pipeline/geminiUse.js";
import { loadHold, setHold } from "../src/pipeline/hold.js";
import { hasOpenJobs, jobsForBatch, parkJob } from "../src/pipeline/queue.js";
import { Worker } from "../src/pipeline/worker.js";
import type { RunOptions, RunResult } from "../src/proc/run.js";
import { SignInWindowError } from "../src/proc/signInWindow.js";
import { TOKEN_HEADER } from "../src/security/localGuard.js";
import { buildServer } from "../src/server.js";
import { saveBotSettings } from "../src/settings/botSettings.js";
import { APP_VERSION, FakeWindows, HOME, claudeUsage, claudeUsageFor, captionParts, connectionsFor, createHarness, extraUsage, geminiUsage, installToolsFor, result, type Harness } from "./harness.js";

/*
 * Nothing here starts a program: `h.run` is a function that answers from `signedIn`, and
 * `windows` only notes what it was asked to open. `beforeEach` proves both before a test may
 * sign in or out. The engine checks, the worker, the hold and the server are the real ones.
 */

const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "test-token-123";
const WRITE = { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN, "content-type": "application/json" };

const CLAUDE = "claude-cli";
const GEMINI = "antigravity-cli";
const BOTH: readonly EngineId[] = [CLAUDE, GEMINI];
const PROGRAM: Readonly<Record<EngineId, string>> = { [CLAUDE]: "/bin/claude", [GEMINI]: "/bin/agy" };
const SIGN_OUT: Readonly<Record<EngineId, string>> = { [CLAUDE]: "/bin/claude auth logout", [GEMINI]: "/bin/agy logout" };
const STATUS: Readonly<Record<EngineId, string>> = { [CLAUDE]: "/bin/claude auth status", [GEMINI]: "/bin/agy login --status" };
const QUOTA: Readonly<Record<EngineId, string>> = { [CLAUDE]: "/bin/claude -p /usage --output-format stream-json --verbose", [GEMINI]: "/bin/agy usage --json" };
const NAME: Readonly<Record<EngineId, string>> = { [CLAUDE]: "Claude", [GEMINI]: "Gemini" };

/** What the stand-ins print about the account. None of it may ever leave them. */
const EMAIL = "made.up.person@example.com";
const LINK = "https://accounts.example.com/device?user_code=WXYZ-1234";
const CODE = "WXYZ-1234";
const PRIVATE = [EMAIL, "made.up.person", LINK, "accounts.example.com", CODE, "Made Up Org"];
const CHATTER = `Signed in as ${EMAIL}. Open ${LINK} and enter ${CODE}.`;

let h: Harness;
let signedIn: Record<EngineId, boolean>;
let method: string;
/** The answers the stand-ins give instead of the usual ones, by command line. */
let instead: Map<string, RunResult | Error>;
/** Commands that wait before they answer. */
let slow: Map<string, Promise<void>>;
let run: ReturnType<typeof runFor>;
/** Every program that was started, and every one that was stopped on request, in order. */
let started: string[];
let stopped: string[];
let monitor: AccountMonitor;
let worker: Worker;
let windows: FakeWindows;
let connections: Connections;
/** What Claude says about the plan, shared by the cards, the engine check and the batch start. */
let usage: ClaudeUsage;
let app: FastifyInstance;
let answers: string[];

function deferred(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function usual(line: string): RunResult {
  switch (line) {
    case STATUS[CLAUDE]: {
      const authMethod = signedIn[CLAUDE] ? method : "none";
      const account = signedIn[CLAUDE] ? { email: EMAIL, orgName: "Made Up Org", loginExpiresAt: "2027-01-20T10:00:00Z" } : {};
      return result({ exitCode: signedIn[CLAUDE] ? 0 : 1, stdout: JSON.stringify({ loggedIn: signedIn[CLAUDE], authMethod, ...account }), stderr: CHATTER });
    }
    case STATUS[GEMINI]:
      return result({ exitCode: signedIn[GEMINI] ? 0 : 1, stdout: CHATTER, stderr: CHATTER });
    case SIGN_OUT[CLAUDE]:
      signedIn[CLAUDE] = false;
      return result({ stdout: `Signed out ${EMAIL}` });
    case SIGN_OUT[GEMINI]:
      signedIn[GEMINI] = false;
      return result({ stdout: `Signed out ${EMAIL}` });
    case QUOTA[CLAUDE]:
      return result({ stdout: `${JSON.stringify({ type: "system", account: EMAIL, url: LINK })}\n${claudeUsage()}`, stderr: CHATTER });
    case QUOTA[GEMINI]:
      return result({ stdout: geminiUsage({ response: CHATTER, account: EMAIL }), stderr: CHATTER });
    default:
      throw new Error(`The stand-in was asked for something it doesn't know: ${line}`);
  }
}

/**
 * Answers like the harness, after the wait in `slow`, and can be stopped while it waits. A check
 * can outlive its test, so each test has its own, which never writes into the notes of the next.
 */
const runFor = (own: { h: Harness; started: string[]; stopped: string[]; slow: Map<string, Promise<void>> }) => async (command: string, options: RunOptions): Promise<RunResult> => {
  const line = `${command} ${options.args.join(" ")}`;
  own.started.push(line);
  const wait = own.slow.get(line);
  if (wait !== undefined) {
    const { signal } = options;
    const abort = new Promise<"stopped">((resolve) => {
      signal?.addEventListener("abort", () => {
        resolve("stopped");
      });
    });
    if ((await Promise.race([wait, abort])) === "stopped") {
      // A real program is not gone at once either.
      await pause();
      own.stopped.push(line);
      return result({ exitCode: null, aborted: true });
    }
  }
  return own.h.run(command, options);
};

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

const asked = (line: string): number => started.filter((s) => s === line).length;
const at = (line: string): number => started.lastIndexOf(line);

async function send(method: "GET" | "POST", url: string, own: { headers?: Record<string, string>; payload?: object } = {}): Promise<LightMyRequestResponse> {
  const res = await app.inject({ method, url, headers: own.headers ?? (method === "GET" ? { host: HOST } : WRITE), ...(method === "POST" ? { payload: own.payload ?? {} } : {}) });
  answers.push(res.body);
  return res;
}

const post = (url: string): Promise<LightMyRequestResponse> => send("POST", url);
const act = (engine: EngineId, what: "sign-in" | "cancel" | "disconnect" | "switch"): Promise<LightMyRequestResponse> => post(`/api/connections/${engine}/${what}`);
const refresh = (): Promise<LightMyRequestResponse> => post("/api/connections/refresh");
const errorOf = (res: LightMyRequestResponse): string => res.json<{ error: string }>().error;

async function see(): Promise<ConnectionsReport> {
  const res = await send("GET", "/api/connections");
  expect(res.statusCode).toBe(200);
  return ConnectionsReportSchema.parse(res.json());
}

async function seeOne(engine: EngineId): Promise<Connection> {
  const found = (await see()).connections.find((c) => c.engine === engine);
  if (found === undefined) throw new Error(`Nothing about ${engine}.`);
  return found;
}

async function settle(engine: EngineId, state: Connection["state"]): Promise<Connection> {
  await expect.poll(async () => (await seeOne(engine)).state).toBe(state);
  return seeOne(engine);
}

/** The action is over when another one is allowed. */
async function over(): Promise<void> {
  await expect.poll(async () => (await see()).connections.some((c) => ["signing-in", "checking", "waiting-to-disconnect", "disconnecting"].includes(c.state))).toBe(false);
}

const log = (): string => h.db.prepare("SELECT message FROM bot_log ORDER BY id").all().map((row) => String(row["message"])).join("\n");
const hold = (): { reason: string; engine: string } | null => {
  const now = loadHold(h.db, h.clock);
  return now === null ? null : { reason: now.reason, engine: now.engine };
};

/** One video in a batch, with its first job waiting. */
async function startBatch(): Promise<string> {
  const r = await ingestUpload(
    { db: h.db, dataDir: h.dataDir, loader: DEFAULT_LOADER, run: h.run, findExecutable: h.findExecutable, now: () => h.clock, maxBytes: 1024 * 1024 },
    "one.mp4",
    Readable.from([Buffer.from("bytes of one")]),
  );
  if (!r.ok) throw new Error(r.error);
  return (await h.pipeline.startBatch([r.video.id])).id;
}

/** Runs the batch's job until `open` is called. */
function holdJob(): { open: () => void; ran: () => number } {
  const gate = deferred();
  const job = vi.spyOn(h.pipeline, "runJob").mockImplementation(() => gate.promise);
  worker.kick();
  expect(worker.isRunning()).toBe(true);
  return { open: gate.open, ran: () => job.mock.calls.length };
}

function connect(own: Parameters<typeof connectionsFor>[1] = {}): Connections {
  usage = claudeUsageFor(h, monitor, run);
  h.claudeUsage = usage;
  return connectionsFor(h, { engines: monitor, worker, run, openWindow: windows.open, claudeUsage: usage, ...own });
}

async function serve(): Promise<FastifyInstance> {
  const server = await buildServer({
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
    kickWorker: () => {
      worker.kick();
    },
    ...captionParts(h),
    connections,
    installTools: installToolsFor(h),
  });
  await server.ready();
  return server;
}

/** The user finishes in the window, and it closes by itself. */
function finishSignIn(engine: EngineId): void {
  signedIn[engine] = true;
  windows.end("closed");
}

beforeEach(async () => {
  h = createHarness(MIGRATIONS);
  signedIn = { [CLAUDE]: true, [GEMINI]: true };
  method = "claude.ai";
  instead = new Map();
  slow = new Map();
  started = [];
  stopped = [];
  const own = { h, started, stopped, slow };
  run = runFor(own);
  answers = [];
  const answer = (call: { command: string; args: readonly string[] }): RunResult => {
    const line = `${call.command} ${call.args.join(" ")}`;
    const own = instead.get(line);
    if (own instanceof Error) throw own;
    return own ?? usual(line);
  };
  h.claude = answer;
  h.agy = answer;
  h.ffmpeg = (call) => (call.args.at(-1) === "-version" ? result({ stdout: "ffmpeg version 7.0" }) : null);
  windows = new FakeWindows();
  monitor = createEngineMonitor(
    { env: {}, platform: process.platform, homeDir: HOME, findExecutable: h.findExecutable, claudeStart: h.claudeStart, run, readTextFile: h.readTextFile, extraUsage: () => usage.extra(), now: () => h.clock },
    (report, accounts, changed) => {
      own.h.report = report;
      logEngineReport(own.h.db, report);
      afterEngineCheck(own.h.db, report, accounts, changed, own.h.clock);
    },
  );
  h.check = () => monitor.run({ deep: false });
  h.latest = () => monitor.latest() ?? h.report;
  h.accounts = () => monitor.accounts();
  worker = new Worker({ db: h.db, pipeline: h.pipeline, now: () => h.clock });
  connections = connect();
  app = await serve();

  // Only the stand-in knows the made-up person, so this proves which program would be asked.
  for (const engine of BOTH) {
    expect(await h.findExecutable(engine === CLAUDE ? "claude" : "agy")).toBe(PROGRAM[engine]);
  }
  expect((await h.run("/bin/agy", { args: ["login", "--status"], timeoutMs: 1 })).stdout).toContain(EMAIL);
  const claude = await h.claudeStart();
  if (claude === null) throw new Error("The stand-in for Claude is missing.");
  expect((await h.run(claude.command, { args: ["auth", "status"], env: claude.env, timeoutMs: 1 })).stdout).toContain(EMAIL);
});

afterEach(async () => {
  windows.closing = Promise.resolve();
  await Promise.all([worker.stop(), connections.stop()]);
  await app.close();
  vi.restoreAllMocks();
  h.cleanup();
});

describe("what the page sees", () => {
  it("says it is still checking before the first check, and looking starts nothing", async () => {
    const report = await see();
    expect(report.connections.map((c) => [c.engine, c.state])).toEqual([
      [CLAUDE, "checking"],
      [GEMINI, "checking"],
    ]);
    expect(report).toMatchObject({ hold: null, appVersion: APP_VERSION });
    expect(started).toEqual([]);
    expect(windows.opened).toEqual([]);
  });

  it("shows both accounts after a check, with the end of Claude's sign-in", async () => {
    await monitor.run({ deep: false });
    const before = started.length;
    const { connections: both } = await see();
    expect(both[0]).toEqual({ engine: CLAUDE, state: "connected", detail: "Signed in with your Claude plan.", fix: null, signInEndsAt: "2027-01-20T10:00:00.000Z", quota: null });
    expect(both[1]).toEqual({ engine: GEMINI, state: "connected", detail: "Signed in with your Google AI plan.", fix: null, signInEndsAt: null, quota: null });
    expect(started).toHaveLength(before);
  });

  it.each([
    ["none", "not-signed-in", null],
    ["api_key", "wrong-account", /ANTHROPIC_API_KEY/],
    ["api_key_helper", "wrong-account", /apiKeyHelper.*Switching accounts can't change it/],
    ["third_party", "wrong-account", /CLAUDE_CODE_USE_.*Switching accounts can't change it/],
    ["oauth_token", "wrong-account", /CLAUDE_CODE_OAUTH_TOKEN.*Switching accounts can't change it/],
    [EMAIL, "wrong-account", /Switch account/],
  ])("Claude signed in with %s is %s", async (authMethod, state, fix) => {
    method = authMethod;
    await monitor.run({ deep: false });
    const claude = await seeOne(CLAUDE);
    expect(claude).toMatchObject({ state, signInEndsAt: null, quota: null });
    if (fix === null) expect(claude.fix).toBeNull();
    else expect(claude.fix).toMatch(fix);
  });

  it.each<[string, RunResult | Error, string]>([
    ["gives an answer that can't be read", result({ exitCode: 1, stdout: CHATTER }), "could not be read"],
    ["gives no answer", result(), "could not be read"],
    ["takes too long", result({ exitCode: null, timedOut: true }), "too long"],
    ["can't be started", new Error(CHATTER), "could not be started"],
  ])("never calls Claude signed out when it %s", async (_name, answer, words) => {
    instead.set(STATUS[CLAUDE], answer);
    await monitor.run({ deep: false });
    const claude = await seeOne(CLAUDE);
    expect(claude.state).toBe("unknown");
    expect(claude.detail).toContain(words);
    expect(claude.fix).not.toBeNull();
    // It could be any account, so it gets no work.
    expect(monitor.latest()?.engines[CLAUDE]).toBe(false);
    await expect(startBatch()).rejects.toThrow("The engine check found problems.");
  });

  it("leaves the end of Claude's sign-in open when the tool gives none that can be read", async () => {
    for (const loginExpiresAt of [null, "soon", 7, "+010000-01-01T00:00:00Z", "-000001-12-31T00:00:00Z"]) {
      instead.set(STATUS[CLAUDE], result({ stdout: JSON.stringify({ authMethod: "claude.ai", loginExpiresAt }) }));
      await monitor.run({ deep: false });
      expect(await seeOne(CLAUDE)).toMatchObject({ state: "connected", signInEndsAt: null });
    }
  });

  it.each<[string, RunResult | Error, string]>([
    ["is signed out", result({ exitCode: 1, stdout: CHATTER }), "not-signed-in"],
    ["fails in another way", result({ exitCode: 2 }), "unknown"],
    ["can't be started", new Error("no"), "unknown"],
  ])("Gemini that %s", async (_name, answer, state) => {
    instead.set(STATUS[GEMINI], answer);
    await monitor.run({ deep: false });
    expect(await seeOne(GEMINI)).toMatchObject({ state, quota: null });
  });

  it("says why a signed-in Gemini gets no work", async () => {
    h.agyConfig = JSON.stringify({ userSettings: { useAiCredits: false, enableAdc: true } });
    await monitor.run({ deep: false });
    expect(await seeOne(GEMINI)).toMatchObject({ state: "wrong-account", fix: expect.stringContaining("enableAdc") as string });
    h.agyConfig = JSON.stringify({ userSettings: { useAiCredits: true } });
    await monitor.run({ deep: false });
    const paid = await seeOne(GEMINI);
    expect(paid.state).toBe("connected");
    expect(paid.detail).toContain("Gemini stays off for now");
    expect(paid.fix).not.toBeNull();
  });

  it("shows tools that are not installed", async () => {
    h.missing.add("claude").add("agy");
    await monitor.run({ deep: false });
    for (const engine of BOTH) expect(await seeOne(engine)).toMatchObject({ state: "not-installed", fix: expect.any(String) as string });
  });

  it("keeps what it knows about Gemini's account during a test prompt, which doesn't ask for it", async () => {
    await monitor.run({ deep: false });
    instead.set("/bin/agy", result());
    h.agy = () => result({ stdout: JSON.stringify({ status: "SUCCESS", response: "OK" }) });
    await monitor.run({ deep: true });
    expect((await seeOne(GEMINI)).state).toBe("connected");
  });

  it("shows the pause", async () => {
    setHold(h.db, "sign-in-lost", GEMINI, h.clock);
    expect((await see()).hold).toEqual({ reason: "sign-in-lost", engine: GEMINI, at: h.clock.toISOString() });
  });
});

describe("signing in", () => {
  it.each<[EngineId, readonly string[]]>([
    [CLAUDE, ["auth", "login", "--claudeai"]],
    [GEMINI, ["login"]],
  ])("opens %s's own sign-in, and believes only its status", async (engine, args) => {
    signedIn[engine] = false;
    await monitor.run({ deep: false });
    expect(monitor.latest()?.engines[engine]).toBe(false);

    const res = await act(engine, "sign-in");
    expect(res.statusCode).toBe(202);
    expect(ConnectionsReportSchema.parse(res.json()).connections.find((c) => c.engine === engine)?.state).toBe("signing-in");
    expect(windows.opened).toHaveLength(1);
    const window = windows.opened[0];
    expect(window).toMatchObject({ tool: PROGRAM[engine], args, timeoutMs: 600_000 });
    expect(window?.env["CLAUDE_CONFIG_DIR"]).toBe(engine === CLAUDE ? path.join(h.dataDir, "claude-signin") : undefined);
    expect((await seeOne(engine)).state).toBe("signing-in");

    const before = asked(STATUS[engine]);
    const gate = deferred();
    slow.set(STATUS[engine], gate.promise);
    finishSignIn(engine);
    await expect.poll(async () => (await seeOne(engine)).state).toBe("checking");
    gate.open();
    expect(await settle(engine, "connected")).toMatchObject({ state: "connected" });
    expect(asked(STATUS[engine])).toBe(before + 1);
    expect(monitor.latest()?.engines[engine]).toBe(true);
    expect(started).not.toContain(SIGN_OUT[engine]);
  });

  it.each<[string, () => void, RegExp]>([
    ["is closed early", () => { windows.end("closed"); }, /closed before the sign-in was finished/],
    ["runs into the time limit", () => { windows.end("timed-out"); }, /took longer than 10 minutes/],
    ["doesn't close", () => { windows.end("stop-failed"); }, /didn't close. Please close it yourself/],
    ["can't be opened", () => { windows.end(new SignInWindowError("The sign-in window could not be opened.")); }, /could not be opened/],
  ])("says so when the window %s", async (_name, end, words) => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    expect((await act(CLAUDE, "sign-in")).statusCode).toBe(202);
    end();
    const claude = await settle(CLAUDE, "not-signed-in");
    expect(claude.detail).toMatch(words);
    // The next check is about the account again, not about the window.
    await refresh();
    expect((await seeOne(CLAUDE)).detail).not.toMatch(words);
  });

  it("survives a window that fails before it opens", async () => {
    signedIn[GEMINI] = false;
    await monitor.run({ deep: false });
    connections = connect({
      openWindow: () => {
        throw new SignInWindowError("Signing in from the app works only on Windows and on a Mac.");
      },
    });
    await app.close();
    app = await serve();
    expect((await act(GEMINI, "sign-in")).statusCode).toBe(202);
    expect((await settle(GEMINI, "not-signed-in")).detail).toContain("only on Windows and on a Mac");
    expect(log()).toContain("only on Windows and on a Mac");
  });

  it("does not call Claude signed out when it doesn't say whether the sign-in worked", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    instead.set(STATUS[CLAUDE], result({ exitCode: 1, stdout: CHATTER }));
    windows.end("closed");
    expect((await settle(CLAUDE, "unknown")).detail).toBe("Claude Code's answer could not be read.");
  });

  it("shows the truth after a restart when the app was killed during a sign-in", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    // The window outlives the app, and the user finishes in it.
    signedIn[CLAUDE] = true;
    const next = createEngineMonitor({ env: {}, platform: process.platform, homeDir: HOME, findExecutable: h.findExecutable, claudeStart: h.claudeStart, run, readTextFile: h.readTextFile, extraUsage: () => null, now: () => h.clock });
    await next.run({ deep: false });
    expect(connect({ engines: next }).report().connections[0]).toMatchObject({ engine: CLAUDE, state: "connected" });
  });

  it("shows a stuck window also when the sign-in worked", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    signedIn[CLAUDE] = true;
    windows.end("stop-failed");
    expect((await settle(CLAUDE, "connected")).detail).toContain("Please close it yourself");
    expect(log()).toContain("Please close it yourself");
  });

  it("does not open a window when the tool is missing", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    h.missing.add("claude");
    const res = await act(CLAUDE, "sign-in");
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toContain("Claude Code was not found");
    expect(windows.opened).toEqual([]);
    expect((await seeOne(CLAUDE)).state).toBe("not-installed");
    expect(await act(GEMINI, "disconnect").then((r) => r.statusCode)).toBe(202);
  });

  it("says why when the app's own folder for Claude can't be made", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    connections = connect({ claudeStart: () => Promise.reject(new Error("The app's own folder for Claude could not be made.")) });
    await expect(connections.signIn(CLAUDE)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("own folder") as string });
    await expect(connections.signIn(GEMINI)).rejects.toThrow("already signed in");
    expect(windows.opened).toEqual([]);
  });

  it("does not replace an account that is signed in, so an old tab can't skip the warning", async () => {
    await monitor.run({ deep: false });
    for (const engine of BOTH) {
      const res = await act(engine, "sign-in");
      expect(res.statusCode).toBe(409);
      expect(errorOf(res)).toContain("already signed in");
    }
    expect(windows.opened).toEqual([]);
  });

  it("asks again before it refuses, because a sign-in can be lost since the last check", async () => {
    await monitor.run({ deep: false });
    signedIn[CLAUDE] = false;
    expect((await act(CLAUDE, "sign-in")).statusCode).toBe(202);
    expect(windows.isOpen).toBe(true);
  });

  it("forgets a test prompt that failed because nobody was signed in", async () => {
    signedIn[GEMINI] = false;
    h.agy = () => result({ exitCode: 1, stdout: "{}" });
    await monitor.run({ deep: true });
    h.agy = (call) => usual(`${call.command} ${call.args.join(" ")}`);
    expect(monitor.latest()?.engines[GEMINI]).toBe(false);
    expect((await act(GEMINI, "sign-in")).statusCode).toBe(202);
    finishSignIn(GEMINI);
    await settle(GEMINI, "connected");
    expect(monitor.latest()?.engines[GEMINI]).toBe(true);
  });

  it("keeps a failed test prompt of Gemini when a sign-in is refused, or when Claude signs in", async () => {
    h.agy = (call) => (call.args[0] === "-p" ? result({ exitCode: 1, stdout: "{}" }) : usual(`${call.command} ${call.args.join(" ")}`));
    await monitor.run({ deep: true });
    h.agy = (call) => usual(`${call.command} ${call.args.join(" ")}`);
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    expect((await act(GEMINI, "sign-in")).statusCode).toBe(409);
    expect(monitor.latest()?.engines[GEMINI]).toBe(false);
    await act(CLAUDE, "sign-in");
    finishSignIn(CLAUDE);
    await settle(CLAUDE, "connected");
    expect(monitor.latest()?.engines[GEMINI]).toBe(false);
  });

  it("does not trust a check that was already running when the sign-in ended", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    // The other tool is slow, so this check has Claude's old answer and is still running.
    const gate = deferred();
    slow.set(STATUS[GEMINI], gate.promise);
    const early = monitor.run({ deep: false });
    await expect.poll(() => asked(STATUS[CLAUDE])).toBe(2);
    finishSignIn(CLAUDE);
    gate.open();
    await early;
    expect((await settle(CLAUDE, "connected")).state).toBe("connected");
    expect(asked(STATUS[CLAUDE])).toBe(3);
  });
});

describe("cancelling a sign-in", () => {
  it("answers when the window is gone and the tool was asked", async () => {
    signedIn[GEMINI] = false;
    await monitor.run({ deep: false });
    await act(GEMINI, "sign-in");
    const gate = deferred();
    windows.closing = gate.promise;
    let answered = false;
    const cancelling = act(GEMINI, "cancel").then((res) => {
      answered = true;
      return res;
    });
    await settle(GEMINI, "checking");
    expect(answered).toBe(false);
    gate.open();
    const res = await cancelling;
    expect(res.statusCode).toBe(200);
    expect(windows.isOpen).toBe(false);
    const gemini = ConnectionsReportSchema.parse(res.json()).connections.find((c) => c.engine === GEMINI);
    expect(gemini).toMatchObject({ state: "not-signed-in", detail: "The sign-in was cancelled." });
    expect((await act(GEMINI, "sign-in")).statusCode).toBe(202);
  });

  it("refuses when that account has no sign-in open", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    expect((await act(CLAUDE, "cancel")).statusCode).toBe(409);
    await act(CLAUDE, "sign-in");
    expect((await act(GEMINI, "cancel")).statusCode).toBe(409);
    expect(windows.isOpen).toBe(true);
    expect((await act(CLAUDE, "cancel")).statusCode).toBe(200);
    expect((await act(CLAUDE, "cancel")).statusCode).toBe(409);
  });

  it("does not cancel a sign-out", async () => {
    await monitor.run({ deep: false });
    const gate = deferred();
    slow.set(SIGN_OUT[CLAUDE], gate.promise);
    await act(CLAUDE, "disconnect");
    expect((await act(CLAUDE, "cancel")).statusCode).toBe(409);
    gate.open();
    await settle(CLAUDE, "not-signed-in");
  });
});

describe("disconnecting", () => {
  it.each(BOTH)("signs %s out with one command, asks for the status, and pauses nothing without a batch", async (engine) => {
    await monitor.run({ deep: false });
    const gate = deferred();
    slow.set(SIGN_OUT[engine], gate.promise);
    const res = await act(engine, "disconnect");
    expect(res.statusCode).toBe(202);
    expect((await seeOne(engine)).state).toBe("disconnecting");
    gate.open();
    await settle(engine, "not-signed-in");
    expect(asked(SIGN_OUT[engine])).toBe(1);
    expect(at(STATUS[engine])).toBeGreaterThan(at(SIGN_OUT[engine]));
    const call = h.calls.find((c) => `${c.command} ${c.args.join(" ")}` === SIGN_OUT[engine]);
    expect(call?.claudeFolder).toBe(engine === CLAUDE ? path.join(h.dataDir, "claude-signin") : undefined);
    // Work and the other buttons wait for it, so it may not take long.
    expect(call?.timeoutMs).toBe(30_000);
    expect(monitor.latest()?.engines[engine]).toBe(false);
    expect(hold()).toBeNull();
    expect(windows.opened).toEqual([]);
    const other = engine === CLAUDE ? GEMINI : CLAUDE;
    expect(started).not.toContain(SIGN_OUT[other]);
    expect((await seeOne(other)).state).toBe("connected");
  });

  it("finishes the running step first, then signs out and keeps the work paused", async () => {
    const batchId = await startBatch();
    const job = holdJob();
    const res = await act(CLAUDE, "disconnect");
    expect(res.statusCode).toBe(202);
    expect(await seeOne(CLAUDE)).toMatchObject({ state: "waiting-to-disconnect" });
    expect((await see()).hold).toMatchObject({ reason: "disconnect", engine: CLAUDE });
    expect(started).not.toContain(SIGN_OUT[CLAUDE]);

    job.open();
    await settle(CLAUDE, "not-signed-in");
    expect(asked(SIGN_OUT[CLAUDE])).toBe(1);
    expect(job.ran()).toBe(1);
    worker.kick();
    await worker.whenIdle();
    expect(job.ran()).toBe(1);
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
    expect(hasOpenJobs(h.db)).toBe(true);
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("running");
  });

  it("pauses a batch that waits between two steps", async () => {
    await startBatch();
    await act(GEMINI, "disconnect");
    await settle(GEMINI, "not-signed-in");
    expect(hold()).toEqual({ reason: "disconnect", engine: GEMINI });
  });

  it("pauses a batch that waits for quota", async () => {
    const batchId = await startBatch();
    for (const job of jobsForBatch(h.db, batchId)) parkJob(h.db, job.id, new Date(h.clock.getTime() + 3_600_000), "Waiting for quota.", h.clock);
    await act(CLAUDE, "disconnect");
    await settle(CLAUDE, "not-signed-in");
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
  });

  it("pauses a batch that was started while the sign-out ran", async () => {
    await monitor.run({ deep: false });
    const gate = deferred();
    slow.set(SIGN_OUT[GEMINI], gate.promise);
    await act(GEMINI, "disconnect");
    await startBatch();
    expect(hold()).toBeNull();
    gate.open();
    await settle(GEMINI, "not-signed-in");
    expect(hold()).toEqual({ reason: "disconnect", engine: GEMINI });
  });

  it("does not call it a lost sign-in when a batch that waits for Continue is all there is", async () => {
    saveBotSettings(h.db, "manager", { ...DEFAULT_MANAGER, executionMode: "step-by-step" });
    const batchId = await startBatch();
    while (await worker.runOnce()) {
      // the first step
    }
    expect(h.pipeline.mustGetBatch(batchId).state).toBe("waiting");
    await act(GEMINI, "disconnect");
    await settle(GEMINI, "not-signed-in");
    await refresh();
    expect(hold()).toBeNull();
    // Signed out somewhere else, it is one.
    await act(GEMINI, "sign-in");
    finishSignIn(GEMINI);
    await settle(GEMINI, "connected");
    signedIn[GEMINI] = false;
    const res = await refresh();
    expect(ConnectionsReportSchema.parse(res.json()).hold).toMatchObject({ reason: "sign-in-lost", engine: GEMINI });
  });

  it("keeps a pause for Claude, and lets one for Claude replace one for Gemini", async () => {
    await startBatch();
    setHold(h.db, "sign-in-lost", CLAUDE, h.clock);
    await act(GEMINI, "disconnect");
    await settle(GEMINI, "not-signed-in");
    expect(hold()).toEqual({ reason: "sign-in-lost", engine: CLAUDE });
    setHold(h.db, "sign-in-lost", GEMINI, h.clock);
    await act(CLAUDE, "disconnect");
    await settle(CLAUDE, "not-signed-in");
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
  });

  it.each<[string, RunResult | Error]>([
    ["did nothing", result({ stdout: "Signed out." })],
    ["took too long", result({ exitCode: null, timedOut: true })],
    ["could not be started", new Error(CHATTER)],
  ])("says so and stops when the sign-out %s", async (_name, answer) => {
    await monitor.run({ deep: false });
    instead.set(SIGN_OUT[CLAUDE], answer);
    expect((await act(CLAUDE, "switch")).statusCode).toBe(202);
    await over();
    const claude = await seeOne(CLAUDE);
    expect(claude.state).toBe("connected");
    expect(claude.detail).toContain("still signed in");
    expect(windows.opened).toEqual([]);
    expect(asked(SIGN_OUT[CLAUDE])).toBe(1);
  });

  it("names the setting when signing out can't change the sign-in", async () => {
    method = "third_party";
    await monitor.run({ deep: false });
    instead.set(SIGN_OUT[CLAUDE], result());
    await act(CLAUDE, "switch");
    await over();
    const claude = await seeOne(CLAUDE);
    expect(claude.state).toBe("wrong-account");
    expect(claude.detail).toContain("still signed in");
    expect(claude.fix).toContain("CLAUDE_CODE_USE_");
    expect(windows.opened).toEqual([]);
  });

  it("believes the status when the sign-out command itself failed", async () => {
    await monitor.run({ deep: false });
    instead.set(SIGN_OUT[GEMINI], result({ exitCode: 1 }));
    signedIn[GEMINI] = false;
    // The last check still says signed in, and the command fails because it isn't.
    const res = await act(GEMINI, "switch");
    expect(res.statusCode).toBe(202);
    await settle(GEMINI, "signing-in");
    expect(windows.opened).toHaveLength(1);
  });

  it("refuses when nobody is signed in", async () => {
    signedIn[GEMINI] = false;
    await monitor.run({ deep: false });
    const res = await act(GEMINI, "disconnect");
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toContain("not signed in");
    expect(started).not.toContain(SIGN_OUT[GEMINI]);
  });
});

describe("switching accounts", () => {
  it.each(BOTH)("signs %s out, then opens the sign-in window", async (engine) => {
    await monitor.run({ deep: false });
    expect((await act(engine, "switch")).statusCode).toBe(202);
    await settle(engine, "signing-in");
    expect(asked(SIGN_OUT[engine])).toBe(1);
    expect(windows.opened).toHaveLength(1);
    finishSignIn(engine);
    await settle(engine, "connected");
  });

  it("waits for the running step, and leaves going on to the user", async () => {
    await startBatch();
    const job = holdJob();
    await act(CLAUDE, "switch");
    expect((await seeOne(CLAUDE)).state).toBe("waiting-to-disconnect");
    expect(windows.opened).toEqual([]);
    job.open();
    await settle(CLAUDE, "signing-in");
    finishSignIn(CLAUDE);
    await settle(CLAUDE, "connected");
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
    expect(job.ran()).toBe(1);
  });

  it("says that the account is disconnected when the new sign-in is cancelled", async () => {
    await monitor.run({ deep: false });
    await act(CLAUDE, "switch");
    await settle(CLAUDE, "signing-in");
    await act(CLAUDE, "cancel");
    expect(await seeOne(CLAUDE)).toMatchObject({ state: "not-signed-in", detail: "The sign-in was cancelled, so Claude is disconnected." });
  });

  it("opens no window when the tool doesn't say whether the sign-out worked", async () => {
    await monitor.run({ deep: false });
    instead.set(STATUS[CLAUDE], result({ stdout: "?" }));
    await act(CLAUDE, "switch");
    await settle(CLAUDE, "unknown");
    expect(windows.opened).toEqual([]);
  });
});

describe("one thing at a time", () => {
  it("lets only the first of two presses through, whatever they are", async () => {
    await monitor.run({ deep: false });
    const pairs: [EngineId, "disconnect" | "switch", EngineId, "disconnect" | "switch" | "sign-in"][] = [
      [CLAUDE, "disconnect", CLAUDE, "disconnect"],
      [GEMINI, "switch", CLAUDE, "sign-in"],
      [CLAUDE, "switch", GEMINI, "disconnect"],
    ];
    for (const [first, what, second, whatElse] of pairs) {
      signedIn = { [CLAUDE]: true, [GEMINI]: true };
      await monitor.run({ deep: false });
      started.length = 0;
      windows.opened.length = 0;
      const [a, b] = await Promise.all([act(first, what), act(second, whatElse)]);
      expect([a.statusCode, b.statusCode]).toEqual([202, 409]);
      expect(errorOf(b)).toContain(NAME[first]);
      if (what === "switch") {
        await settle(first, "signing-in");
        await act(first, "cancel");
      }
      await over();
      expect(started.filter((line) => line.endsWith("logout"))).toEqual([SIGN_OUT[first]]);
      expect(windows.opened).toHaveLength(what === "switch" ? 1 : 0);
    }
  });

  it("opens one window for two sign-ins at once", async () => {
    signedIn = { [CLAUDE]: false, [GEMINI]: false };
    await monitor.run({ deep: false });
    const codes = await Promise.all([act(CLAUDE, "sign-in"), act(CLAUDE, "sign-in"), act(GEMINI, "sign-in")]);
    expect(codes.map((r) => r.statusCode)).toEqual([202, 409, 409]);
    expect(windows.opened).toHaveLength(1);
  });

  it("is free again after a refusal", async () => {
    await monitor.run({ deep: false });
    expect((await act(CLAUDE, "sign-in")).statusCode).toBe(409);
    expect((await act(CLAUDE, "disconnect")).statusCode).toBe(202);
  });

  it("asks once for two presses on Check again", async () => {
    // The first is still asking when the second comes in. After it, asking again would be right.
    const gate = deferred();
    slow.set(STATUS[CLAUDE], gate.promise);
    const came = vi.spyOn(connections, "refresh");
    const both = Promise.all([refresh(), refresh()]);
    await expect.poll(() => came.mock.calls.length).toBe(2);
    await expect.poll(() => asked(STATUS[CLAUDE])).toBe(1);
    gate.open();
    expect((await both).map((r) => r.statusCode)).toEqual([200, 200]);
    expect(asked(STATUS[CLAUDE])).toBe(1);
    for (const engine of BOTH) expect(asked(QUOTA[engine])).toBe(1);
  });
});

describe("checking again", () => {
  it("reads both accounts and what is left of each plan", async () => {
    const res = await refresh();
    expect(res.statusCode).toBe(200);
    const { connections: both } = ConnectionsReportSchema.parse(res.json());
    expect(both.map((c) => c.quota?.map((q) => q.window))).toEqual([
      ["5 hours", "Weekly"],
      ["Weekly", "5 hours", "Weekly"],
    ]);
    const claude = h.calls.find((c) => c.command === "/bin/claude" && c.args[0] === "-p");
    expect(claude?.cwd).toBe(quotaCheckDir(h.dataDir));
    // Looking again shows the same and starts nothing.
    const before = started.length;
    expect((await see()).connections).toEqual(both);
    expect(started).toHaveLength(before);
  });

  it("asks only accounts that are connected the right way", async () => {
    method = "api_key";
    signedIn[GEMINI] = false;
    await refresh();
    method = "none";
    signedIn[GEMINI] = true;
    h.agyConfig = JSON.stringify({ userSettings: { useAiCredits: true } });
    await refresh();
    for (const engine of BOTH) expect(started).not.toContain(QUOTA[engine]);
    expect((await see()).connections.map((c) => c.quota)).toEqual([null, null]);
  });

  it("asks for no quota while an API key is set for the app", async () => {
    monitor = createEngineMonitor({ env: { ANTHROPIC_API_KEY: "made-up" }, platform: process.platform, homeDir: HOME, findExecutable: h.findExecutable, claudeStart: h.claudeStart, run, readTextFile: h.readTextFile, extraUsage: () => null, now: () => h.clock });
    await connect().refresh();
    for (const engine of BOTH) expect(started).not.toContain(QUOTA[engine]);
  });

  it("shows no quota after a read that failed", async () => {
    await refresh();
    for (const engine of BOTH) {
      expect((await seeOne(engine)).quota).not.toBeNull();
      instead.set(QUOTA[engine], result({ exitCode: 1, stderr: CHATTER }));
    }
    await refresh();
    for (const engine of BOTH) expect(await seeOne(engine)).toMatchObject({ state: "connected", quota: null });
  });

  it("does not ask Claude in a folder that has something in it", async () => {
    mkdirSync(quotaCheckDir(h.dataDir), { recursive: true });
    writeFileSync(path.join(quotaCheckDir(h.dataDir), "CLAUDE.md"), "Write a poem.");
    await refresh();
    expect(started).not.toContain(QUOTA[CLAUDE]);
    expect((await seeOne(CLAUDE)).quota).toBeNull();
  });

  it.each<[EngineId, () => string]>([
    [CLAUDE, () => claudeUsage({ cost: { num_turns: 1 } })],
    [GEMINI, () => geminiUsage({ usage: { input_tokens: 40, output_tokens: 2 } })],
  ])("throws %s's numbers away when the check used some of the plan, and does not ask again", async (engine, answer) => {
    await refresh();
    instead.set(QUOTA[engine], result({ stdout: answer() }));
    await refresh();
    expect((await seeOne(engine)).quota).toBeNull();
    instead.delete(QUOTA[engine]);
    await refresh();
    expect(asked(QUOTA[engine])).toBe(2);
    expect((await seeOne(engine)).quota).toBeNull();
    expect(log().match(/used some of your plan/g)).toHaveLength(1);
    // The other one goes on, and a restart asks again.
    expect((await seeOne(engine === CLAUDE ? GEMINI : CLAUDE)).quota).not.toBeNull();
    await connect().refresh();
    expect(asked(QUOTA[engine])).toBe(3);
  });

  it("starts nothing during a sign-in, and answers with the state", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    const before = started.length;
    const res = await refresh();
    expect(res.statusCode).toBe(200);
    expect(ConnectionsReportSchema.parse(res.json()).connections[0]?.state).toBe("signing-in");
    expect(started).toHaveLength(before);
  });

  it("stops asking for the quota before it signs out, and forgets the numbers", async () => {
    await refresh();
    for (const engine of BOTH) slow.set(QUOTA[engine], new Promise<void>(() => undefined));
    const refreshing = refresh();
    await expect.poll(() => BOTH.every((engine) => asked(QUOTA[engine]) === 2)).toBe(true);
    let stoppedFirst = false;
    h.claude = (call) => {
      const line = `${call.command} ${call.args.join(" ")}`;
      if (line === SIGN_OUT[CLAUDE]) stoppedFirst = stopped.includes(QUOTA[CLAUDE]);
      return usual(line);
    };
    await act(CLAUDE, "switch");
    expect((await refreshing).statusCode).toBe(200);
    await settle(CLAUDE, "signing-in");
    expect(stoppedFirst).toBe(true);
    slow.clear();
    finishSignIn(CLAUDE);
    // Another account may be signed in now, so the old numbers are gone.
    expect((await settle(CLAUDE, "connected")).quota).toBeNull();
    expect((await seeOne(GEMINI)).quota).not.toBeNull();
  });
});

describe("usage credits in the Claude account", () => {
  const PLAN = "Signed in with your Claude plan.";
  const says = (extra: unknown): void => {
    instead.set(QUOTA[CLAUDE], result({ stdout: claudeUsage({ extra }) }));
  };
  const row = async (): Promise<unknown> => (await send("GET", "/api/engines")).json<{ checks: { id: string; status: string }[] }>().checks.find((c) => c.id === "claude-extra-usage")?.status;

  it("keep Claude off while they are on, and the card says why and what to do", async () => {
    says(extraUsage(true));
    await refresh();
    const claude = await seeOne(CLAUDE);
    expect(claude.state).toBe("connected");
    expect(claude.detail).toMatch(/^Signed in, but Claude stays off for now\. Usage credits \(also called extra usage\) are on in Claude/);
    expect(claude.fix).toBe('Turn off "Usage credits" in Claude under Settings > Usage, at https://claude.ai/settings/usage, then press Check again. Powsy never changes this setting itself.');
    // What is left of the plan is still true.
    expect(claude.quota).toHaveLength(2);
    // The engine check that the rest of the app reads says the same at once.
    expect(await row()).toBe("fail");
    expect(monitor.latest()).toMatchObject({ ready: false, engines: { [CLAUDE]: false, [GEMINI]: true } });

    says(extraUsage(false));
    await refresh();
    expect(await seeOne(CLAUDE)).toMatchObject({ state: "connected", detail: PLAN, fix: null });
    expect(await row()).toBe("ok");
    expect(monitor.latest()?.ready).toBe(true);
  });

  it.each<[string, () => RunResult | Error]>([
    ["says nothing about them", () => result({ stdout: claudeUsage() })],
    ["gives them in another shape", () => result({ stdout: claudeUsage({ extra: { enabled: true } }) })],
    ["gives an answer that can't be read", () => result({ exitCode: 1, stdout: CHATTER })],
    ["takes too long", () => result({ exitCode: null, timedOut: true })],
    ["can't be started", () => new Error(CHATTER)],
  ])("are never shown as off when Claude %s, and Claude goes on working", async (_what, answer) => {
    instead.set(QUOTA[CLAUDE], answer());
    await refresh();
    const claude = await seeOne(CLAUDE);
    expect(claude).toMatchObject({ state: "connected", detail: `${PLAN} Powsy couldn't check whether usage credits (also called extra usage) are on in Claude.` });
    expect(claude.fix).toContain("https://claude.ai/settings/usage");
    expect(await row()).toBe("warn");
    expect(monitor.latest()).toMatchObject({ ready: true, engines: { [CLAUDE]: true } });
    await startBatch();
  });

  it("say nothing on the card before Claude was asked, and looking doesn't ask", async () => {
    says(extraUsage(true));
    await monitor.run({ deep: false });
    await see();
    expect(await row()).toBeUndefined();
    expect(await seeOne(CLAUDE)).toMatchObject({ detail: PLAN, fix: null });
    expect(asked(QUOTA[CLAUDE])).toBe(0);
  });

  it("are unknown after a question that used some of the plan", async () => {
    instead.set(QUOTA[CLAUDE], result({ stdout: claudeUsage({ extra: extraUsage(false), cost: { num_turns: 1 } }) }));
    await refresh();
    expect((await seeOne(CLAUDE)).detail).toContain("couldn't check whether usage credits");
    await startBatch();
    expect(asked(QUOTA[CLAUDE])).toBe(1);
  });

  it("are looked up before a batch starts, with nobody looking at AI Engines", async () => {
    says(extraUsage(true));
    await expect(startBatch()).rejects.toThrow(/^Usage credits \(also called extra usage\) are on in Claude.*Turn off "Usage credits"/);
    expect(asked(QUOTA[CLAUDE])).toBe(1);
    expect(hasOpenJobs(h.db)).toBe(false);
    // The card knows it too now.
    expect((await seeOne(CLAUDE)).detail).toContain("Claude stays off for now");
  });

  it("are asked about once when AI Engines was opened just before a batch", async () => {
    says(extraUsage(false));
    await refresh();
    await startBatch();
    expect(asked(QUOTA[CLAUDE])).toBe(1);
  });

  it("belong to the account: another one starts without a verdict", async () => {
    says(extraUsage(true));
    await refresh();
    await act(CLAUDE, "switch");
    await settle(CLAUDE, "signing-in");
    finishSignIn(CLAUDE);
    expect(await settle(CLAUDE, "connected")).toMatchObject({ detail: PLAN, fix: null, quota: null });
    expect(await row()).toBeUndefined();
    says(extraUsage(false));
    await refresh();
    expect(await row()).toBe("ok");
  });

  it("are not asked about while Claude is being signed out, also not by a batch start", async () => {
    await monitor.run({ deep: false });
    slow.set(QUOTA[CLAUDE], new Promise<void>(() => undefined));
    const starting = startBatch();
    await expect.poll(() => asked(QUOTA[CLAUDE])).toBe(1);
    let stoppedFirst = false;
    h.claude = (call) => {
      const line = `${call.command} ${call.args.join(" ")}`;
      if (line === SIGN_OUT[CLAUDE]) stoppedFirst = stopped.includes(QUOTA[CLAUDE]);
      return usual(line);
    };
    await act(CLAUDE, "disconnect");
    await starting;
    await settle(CLAUDE, "not-signed-in");
    expect(stoppedFirst).toBe(true);
    // The batch that started in between waits for the user.
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
  });

  it("can be asked about again after a refused sign-out", async () => {
    await refresh();
    expect((await act(CLAUDE, "sign-in")).statusCode).toBe(409);
    says(extraUsage(true));
    await refresh();
    expect((await seeOne(CLAUDE)).detail).toContain("Claude stays off for now");
  });
});

describe("going on after a pause", () => {
  const release = (): Promise<LightMyRequestResponse> => post("/api/hold/release");

  it("checks Claude, ends the pause and wakes the worker", async () => {
    await startBatch();
    await act(CLAUDE, "switch");
    await settle(CLAUDE, "signing-in");
    finishSignIn(CLAUDE);
    await settle(CLAUDE, "connected");
    const ran = vi.spyOn(h.pipeline, "runJob").mockResolvedValue(undefined);
    const before = asked(STATUS[CLAUDE]);
    const res = await release();
    expect(res.statusCode).toBe(200);
    expect(ConnectionsReportSchema.parse(res.json()).hold).toBeNull();
    expect(asked(STATUS[CLAUDE])).toBe(before + 1);
    await expect.poll(() => ran.mock.calls.length).toBeGreaterThan(0);
  });

  it("stays paused while Claude isn't ready", async () => {
    setHold(h.db, "sign-in-lost", CLAUDE, h.clock);
    signedIn[CLAUDE] = false;
    const res = await release();
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toContain("Claude isn't ready");
    expect(hold()).not.toBeNull();
    signedIn[CLAUDE] = true;
    expect((await release()).statusCode).toBe(200);
  });

  it("goes on without Gemini", async () => {
    setHold(h.db, "sign-in-lost", GEMINI, h.clock);
    signedIn[GEMINI] = false;
    expect((await release()).statusCode).toBe(200);
    expect(hold()).toBeNull();
  });

  it("is refused while an account is being signed out, so no new step starts", async () => {
    await startBatch();
    const job = holdJob();
    await act(CLAUDE, "disconnect");
    expect((await release()).statusCode).toBe(409);
    expect(hold()).not.toBeNull();
    job.open();
    await settle(CLAUDE, "not-signed-in");
    expect(job.ran()).toBe(1);
  });

  it("keeps a sign-out from starting while it checks", async () => {
    await startBatch();
    setHold(h.db, "sign-in-lost", CLAUDE, h.clock);
    const gate = deferred();
    slow.set(STATUS[CLAUDE], gate.promise);
    const first = release();
    const second = release();
    await expect.poll(() => asked(STATUS[CLAUDE])).toBeGreaterThan(0);
    expect((await act(CLAUDE, "disconnect")).statusCode).toBe(409);
    gate.open();
    expect([(await first).statusCode, (await second).statusCode]).toEqual([200, 200]);
    expect(hold()).toBeNull();
  });
});

describe("closing the app", () => {
  /** As the app does it: both are told before either is waited for. */
  const close = (): Promise<unknown> => Promise.all([worker.stop(), connections.stop()]);

  it("closes an open sign-in window first", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    const gate = deferred();
    windows.closing = gate.promise;
    let closed = false;
    const closing = close().then(() => {
      closed = true;
    });
    await pause();
    expect(closed).toBe(false);
    const before = started.length;
    gate.open();
    await closing;
    expect(windows.isOpen).toBe(false);
    await pause();
    expect(started).toHaveLength(before);
  });

  it("writes down that a window stayed open", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    await act(CLAUDE, "sign-in");
    windows.whenStopped = "stop-failed";
    await close();
    expect(log()).toContain("Please close it yourself");
  });

  it("signs nobody out who still waited for a step, and keeps the pause", async () => {
    await startBatch();
    vi.spyOn(h.pipeline, "runJob").mockImplementation(
      (_job, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("Cut off."));
          });
        }),
    );
    worker.kick();
    await act(CLAUDE, "switch");
    expect((await seeOne(CLAUDE)).state).toBe("waiting-to-disconnect");
    await close();
    await pause();
    expect(started).not.toContain(SIGN_OUT[CLAUDE]);
    expect(windows.opened).toEqual([]);
    expect(signedIn[CLAUDE]).toBe(true);
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
  });

  it.each(BOTH)("doesn't say that %s was signed out when the sign-out never ran, or failed", async (engine) => {
    await startBatch();
    instead.set(SIGN_OUT[engine], new Error("no"));
    await act(engine, "disconnect");
    await settle(engine, "connected");
    expect(signedIn[engine]).toBe(true);
    expect(hold()).toEqual({ reason: "disconnect", engine });
    const name = engine === CLAUDE ? "Claude" : "Gemini";
    await expect(h.pipeline.startBatch(undefined)).rejects.toMatchObject({
      status: 409,
      message: `Work is paused because you asked to sign out of ${name}. Your videos are safe. Press Resume first.`,
    });
  });

  it.each(["the worker", "the connections"])("signs nobody out when only %s heard of the closing before the step ended", async (first) => {
    await startBatch();
    const job = holdJob();
    await act(CLAUDE, "disconnect");
    const stopping = first === "the worker" ? worker.stop() : connections.stop();
    job.open();
    await stopping;
    await pause();
    expect(started).not.toContain(SIGN_OUT[CLAUDE]);
    expect(hold()).toEqual({ reason: "disconnect", engine: CLAUDE });
  });

  it("waits for a sign-out that is running, and opens no window after it", async () => {
    await monitor.run({ deep: false });
    const gate = deferred();
    slow.set(SIGN_OUT[GEMINI], gate.promise);
    await act(GEMINI, "switch");
    let closed = false;
    const closing = close().then(() => {
      closed = true;
    });
    await pause();
    expect(closed).toBe(false);
    const before = started.length;
    gate.open();
    await closing;
    await pause();
    expect(windows.opened).toEqual([]);
    expect(started).toHaveLength(before);
  });

  it("opens no window when it closes while the tool is looked up", async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    const gate = deferred();
    connections = connect({ claudeStart: () => gate.promise.then(() => h.claudeStart()) });
    const signingIn = connections.signIn(CLAUDE);
    const refused = expect(signingIn).rejects.toThrow("closing");
    await connections.stop();
    gate.open();
    await refused;
    expect(windows.opened).toEqual([]);
  });

  it("stops asking for the quota, and takes no new request", async () => {
    slow.set(QUOTA[CLAUDE], new Promise<void>(() => undefined));
    const refreshing = refresh();
    await expect.poll(() => asked(QUOTA[CLAUDE])).toBe(1);
    await close();
    expect(stopped).toEqual([QUOTA[CLAUDE]]);
    await refreshing;
    const before = started.length;
    expect((await act(CLAUDE, "disconnect")).statusCode).toBe(409);
    expect((await post("/api/hold/release")).statusCode).toBe(409);
    expect((await refresh()).statusCode).toBe(200);
    expect(started).toHaveLength(before);
  });
});

describe("the routes", () => {
  const WRITES = ["/api/connections/refresh", ...BOTH.flatMap((e) => ["sign-in", "cancel", "disconnect", "switch"].map((what) => `/api/connections/${e}/${what}`)), "/api/hold/release"];

  async function startsNothing(ask: () => Promise<LightMyRequestResponse>, status: number): Promise<void> {
    const before = { started: started.length, hold: hold() };
    expect((await ask()).statusCode).toBe(status);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(started).toHaveLength(before.started);
    expect(windows.opened).toEqual([]);
    expect(hold()).toEqual(before.hold);
  }

  beforeEach(async () => {
    signedIn[CLAUDE] = false;
    await monitor.run({ deep: false });
    setHold(h.db, "sign-in-lost", CLAUDE, h.clock);
  });

  it.each(WRITES)("POST %s starts nothing for another website, without the token, or with fields it doesn't know", async (url) => {
    await startsNothing(() => send("POST", url, { headers: { ...WRITE, origin: "https://evil.example" } }), 403);
    await startsNothing(() => send("POST", url, { headers: { host: HOST, [TOKEN_HEADER]: TOKEN, "content-type": "application/json" } }), 403);
    await startsNothing(() => send("POST", url, { headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" } }), 403);
    await startsNothing(() => send("POST", url, { headers: { ...WRITE, [TOKEN_HEADER]: "nope" } }), 403);
    await startsNothing(() => send("POST", url, { payload: { email: EMAIL } }), 400);
    await startsNothing(() => send("POST", url, { payload: ["--console"] }), 400);
  });

  it.each(["claude", "claude-cli%20--console", "gemini", "..%2Fclaude-cli", "CLAUDE-CLI", "__proto__"])("knows no engine called %s", async (engine) => {
    for (const what of ["sign-in", "cancel", "disconnect", "switch"]) await startsNothing(() => post(`/api/connections/${engine}/${what}`), 404);
  });

  it("starts nothing for a GET, whatever it asks for", async () => {
    await startsNothing(() => send("GET", "/api/connections?refresh=1"), 200);
    for (const url of WRITES) await startsNothing(() => send("GET", url), 404);
  });

  it("takes a request without a body", async () => {
    const res = await app.inject({ method: "POST", url: `/api/connections/${CLAUDE}/sign-in`, headers: { host: HOST, origin: `http://${HOST}`, [TOKEN_HEADER]: TOKEN } });
    expect(res.statusCode).toBe(202);
  });
});

describe("what the tools print about the account", () => {
  it("never reaches an answer, the Bot log or the database", async () => {
    await refresh();
    for (const engine of BOTH) {
      await act(engine, "switch");
      await settle(engine, "signing-in");
      await act(engine, "cancel");
      await act(engine, "sign-in");
      windows.end(new SignInWindowError("The sign-in window could not be opened.", { cause: new Error(CHATTER) }));
      await over();
      await act(engine, "sign-in");
      finishSignIn(engine);
      await settle(engine, "connected");
    }
    await startBatch();
    method = EMAIL;
    await refresh();
    method = "claude.ai";
    for (const engine of BOTH) {
      instead.set(STATUS[engine], result({ exitCode: 3, stdout: CHATTER, stderr: CHATTER }));
      instead.set(SIGN_OUT[engine], new Error(CHATTER));
      instead.set(QUOTA[engine], result({ exitCode: 1, stdout: CHATTER }));
      await act(engine, "disconnect");
      await over();
      await refresh();
    }
    await post("/api/hold/release");
    instead.clear();
    for (const url of ["/api/connections", "/api/engines", "/api/log?limit=500"]) await send("GET", url);

    // The stand-ins did talk about the account in every kind of answer.
    for (const engine of BOTH) for (const line of [STATUS[engine], SIGN_OUT[engine], QUOTA[engine]]) expect(asked(line)).toBeGreaterThan(0);
    const tables = h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row["name"]));
    expect(tables).toContain("bot_log");
    const stored = tables.map((name) => JSON.stringify(h.db.prepare(`SELECT * FROM "${name}"`).all())).join("\n");
    for (const text of PRIVATE) {
      expect(answers.join("\n")).not.toContain(text);
      expect(stored).not.toContain(text);
    }
  });
});
