import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MANAGER } from "@powsy/shared";
import { z } from "zod";
import { agyArgs, callEngineOnce, claudeArgs, parseResetAt, tidyMessage, type EngineRequest } from "../src/engines/cli.js";
import { BudgetExhaustedError, EngineFailedError, EngineSetupError, QuotaError, SignInLostError, WorkPausedError, callEngine, chooseEngine } from "../src/engines/engineCalls.js";
import { createBatch } from "../src/pipeline/batches.js";
import { claudeSignInDir } from "../src/config.js";
import { childEnv, type RunOptions, type RunResult } from "../src/proc/run.js";
import { HOME, agyOk, claudeOk, createHarness, readyReport, result, type Harness } from "./harness.js";

const Answer = z.object({ caption: z.string() });
const schema = { type: "object", properties: { caption: { type: "string" } }, required: ["caption"] };

function req(over: Partial<EngineRequest<{ caption: string }>> = {}): EngineRequest<{ caption: string }> {
  return { engine: "claude-cli", prompt: "Write one caption.", schema: Answer, jsonSchema: schema, timeoutMs: 60_000, modelHint: null, cwd: "/work", ...over };
}

const FOLDER = "/data/claude-signin";
const CLAUDE = { command: "/bin/claude", env: childEnv({ PATH: "/bin" }, FOLDER) };
const AGY = { command: "/bin/agy" };

/** What a tool may print about an account. None of it may be kept. */
const PRIVATE = "Made Up Organisation, https://accounts.example.com/device?code=WXYZ-1234, code WXYZ-1234";

const clock = { now: () => new Date("2026-12-21T02:00:00.000Z") };
const runner = (res: RunResult, seen: RunOptions[] = []) => ({
  ...clock,
  run: (_cmd: string, options: RunOptions) => {
    seen.push(options);
    return Promise.resolve(res);
  },
});

describe("CLI arguments", () => {
  it("runs claude lean, with the prompt on stdin and never --bare", () => {
    const args = claudeArgs(req());
    expect(args).toEqual(["-p", "--output-format", "json", "--json-schema", JSON.stringify(schema), "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--setting-sources", "project"]);
    expect(args).not.toContain("--bare");
    expect(claudeArgs(req({ allowRead: true, modelHint: "sonnet" }))).toEqual(expect.arrayContaining(["--tools", "Read", "--model", "sonnet"]));
  });

  it("runs agy without the shared server and with its own time limit", () => {
    const args = agyArgs(req({ engine: "antigravity-cli", timeoutMs: 120_000 }));
    expect(args.slice(0, 2)).toEqual(["-p", "Write one caption."]);
    expect(args).toEqual(expect.arrayContaining(["--no-server", "--disable-slash-commands", "--print-timeout", "115s", "--output-format", "json"]));
  });
});

describe("callEngineOnce", () => {
  it("returns Claude's structured output and token counts", async () => {
    const seen: RunOptions[] = [];
    const r = await callEngineOnce(runner(claudeOk({ caption: "Hi" }), seen), CLAUDE, req());
    expect(r).toMatchObject({ ok: true, value: { caption: "Hi" }, usage: { inputTokens: 9002, outputTokens: 150 } });
    expect(seen[0]?.stdin).toBe("Write one caption.");
    expect(seen[0]?.cwd).toBe("/work");
    expect(seen[0]?.env).toBe(CLAUDE.env);
  });

  it("reads agy's structured output, or JSON in its response", async () => {
    const a = await callEngineOnce(runner(agyOk({ caption: "A" })), AGY, req({ engine: "antigravity-cli" }));
    expect(a).toMatchObject({ ok: true, value: { caption: "A" }, usage: { inputTokens: 35000 } });
    const b = await callEngineOnce(runner(result({ stdout: JSON.stringify({ status: "SUCCESS", response: '{"caption":"B"}' }) })), AGY, req({ engine: "antigravity-cli" }));
    expect(b).toMatchObject({ ok: true, value: { caption: "B" } });
  });

  it("sorts failures: quota, sign-in, timeout, bad output", async () => {
    const reset = Math.floor(new Date("2026-12-21T05:00:00.000Z").getTime() / 1000);
    const quota = await callEngineOnce(
      runner(result({ exitCode: 1, stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: `Claude AI usage limit reached|${reset}` }) })),
      CLAUDE,
      req(),
    );
    expect(quota).toMatchObject({ ok: false, outcome: "quota", retryable: false });
    expect(quota.ok ? null : quota.resetAt?.toISOString()).toBe("2026-12-21T05:00:00.000Z");

    const auth = await callEngineOnce(runner(result({ exitCode: 1, stderr: "Not logged in. Please run /login" })), CLAUDE, req());
    expect(auth).toMatchObject({ ok: false, outcome: "auth", retryable: false });

    const slow = await callEngineOnce(runner(result({ timedOut: true, exitCode: null })), CLAUDE, req());
    expect(slow).toMatchObject({ ok: false, outcome: "timeout", retryable: true });

    const shape = await callEngineOnce(runner(claudeOk({ wrong: 1 })), CLAUDE, req());
    expect(shape).toMatchObject({ ok: false, outcome: "bad-output", retryable: true });

    const agyQuota = await callEngineOnce(runner(result({ exitCode: 1, stdout: JSON.stringify({ status: "ERROR", error: "RESOURCE_EXHAUSTED: quota" }) })), AGY, req({ engine: "antigravity-cli" }));
    expect(agyQuota).toMatchObject({ ok: false, outcome: "quota" });
  });

  it.each([
    ["antigravity-cli", "Authentication required. Please visit the URL to log in: https://accounts.example.com/o/oauth2/auth?state=made-up"],
    ["antigravity-cli", "not signed in; run `agy login`"],
    ["claude-cli", "Failed to authenticate: OAuth session expired and could not be refreshed"],
    ["claude-cli", "Failed to authenticate: your claude.ai login expired"],
    ["claude-cli", "Login expired · Please run /login"],
  ] as const)("knows that nobody is signed in when %s says: %s", async (engine, words) => {
    const tool = engine === "claude-cli" ? CLAUDE : AGY;
    const inJson = engine === "claude-cli" ? { type: "result", subtype: "success", is_error: true, result: words } : { status: "ERROR", error: words };
    for (const res of [{ stderr: words }, { stdout: words }, { stdout: JSON.stringify(inJson) }]) {
      const r = await callEngineOnce(runner(result({ exitCode: 1, ...res })), tool, req({ engine }));
      expect(r).toMatchObject({ ok: false, outcome: "auth", message: "The CLI is not signed in.", retryable: false });
    }
  });

  it.each([
    ["the limit is reached", "quota", { stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: `Usage limit reached for ${PRIVATE}` }) }, "The usage limit is reached."],
    ["nothing is printed", "failed", { stderr: PRIVATE }, "The CLI ended without an answer (exit code 1)."],
    ["the answer is an error", "failed", { stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result: PRIVATE, api_error_status: 529 }) }, "The CLI reported an error (status 529, exit code 1)."],
    ["the error has a status made of words", "failed", { stdout: JSON.stringify({ type: "result", subtype: PRIVATE, is_error: true, api_error_status: PRIVATE }) }, "The CLI reported an error (exit code 1)."],
    ["the answer is not JSON", "bad-output", { stdout: PRIVATE, stderr: PRIVATE }, "The CLI's output was not the JSON it should print."],
  ] as const)("uses its own words when %s, because the tool's can hold a link or a code", async (_what, outcome, res, message) => {
    const r = await callEngineOnce(runner(result({ exitCode: 1, ...res })), CLAUDE, req());
    expect(r).toMatchObject({ ok: false, outcome, message });
  });

  it("refuses an agy prompt too long for a Windows command line", async () => {
    const seen: RunOptions[] = [];
    const r = await callEngineOnce(runner(agyOk({ caption: "x" }), seen), AGY, req({ engine: "antigravity-cli", prompt: "x".repeat(30_000) }));
    expect(r).toMatchObject({ ok: false, outcome: "failed", retryable: false });
    expect(seen).toEqual([]);
  });

  it("keeps emails and links out of messages and ignores unbelievable reset times", () => {
    expect(tidyMessage("signed in as someone@example.com\n now")).toBe("signed in as [email] now");
    expect(tidyMessage('open "HTTPS://accounts.example.com/device?code=WXYZ-1234" or http://localhost:8085/cb now')).toBe('open "[link]" or [link] now');
    expect(parseResetAt("limit|0000000001", clock.now())).toBeNull();
  });
});

describe("callEngine", () => {
  let h: Harness;
  let batchId: string;
  const ctx = (maxRetries = 2) => ({ batchId, bot: "seo" as const, videoId: null, maxRetries });

  beforeEach(() => {
    h = createHarness();
    batchId = createBatch(h.db, { videoIds: [], manager: { ...DEFAULT_MANAGER, maxCliCallsPerBatch: 3 }, affiliateMode: false }, h.clock);
  });
  afterEach(() => {
    h.cleanup();
  });

  const deps = () => ({
    db: h.db,
    run: h.run,
    now: () => h.clock,
    findExecutable: h.findExecutable,
    claudeStart: h.claudeStart,
    claudeUsage: h.claudeUsage,
    readTextFile: h.readTextFile,
    homeDir: HOME,
    platform: process.platform,
    sleep: () => Promise.resolve(),
  });
  const used = (): number => Number(h.db.prepare("SELECT cli_calls_used AS n FROM batches WHERE id = ?").get(batchId)?.["n"]);
  const ledger = (): string[] => h.db.prepare("SELECT outcome FROM cli_calls ORDER BY id").all().map((r) => String(r["outcome"]));

  it("retries bad output and counts every try against the budget", async () => {
    let n = 0;
    h.claude = () => (++n < 3 ? claudeOk({ nope: true }) : claudeOk({ caption: "third time" }));
    await expect(callEngine(deps(), ctx(), req())).resolves.toEqual({ caption: "third time" });
    expect(used()).toBe(3);
    expect(ledger()).toEqual(["bad-output", "bad-output", "ok"]);
  });

  it("stops when the budget is used up", async () => {
    h.claude = () => claudeOk({ nope: true });
    await expect(callEngine(deps(), ctx(5), req())).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(used()).toBe(3);
  });

  it("gives up after maxRetries", async () => {
    h.claude = () => result({ timedOut: true, exitCode: null });
    await expect(callEngine(deps(), ctx(1), req())).rejects.toBeInstanceOf(EngineFailedError);
    expect(ledger()).toEqual(["timeout", "timeout"]);
  });

  it("never retries a quota error", async () => {
    h.claude = () => result({ exitCode: 1, stderr: "You've hit your limit" });
    await expect(callEngine(deps(), ctx(), req())).rejects.toBeInstanceOf(QuotaError);
    expect(used()).toBe(1);
  });

  it.each([
    ["claude-cli", "Not logged in. Please run /login"],
    ["antigravity-cli", "Not logged in. Run agy login."],
  ] as const)("says that %s was signed out, without trying again", async (engine, stderr) => {
    h.claude = () => result({ exitCode: 1, stderr });
    h.agy = h.claude;
    const err: unknown = await callEngine(deps(), ctx(), req({ engine })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignInLostError);
    expect(err).toMatchObject({ engine });
    // Code that goes on without an engine that can't start must not mistake this for one.
    expect(err).not.toBeInstanceOf(EngineSetupError);
    expect(ledger()).toEqual(["auth"]);
    expect(used()).toBe(1);
  });

  describe("a failure in words the app doesn't know", () => {
    /** What each tool says about its sign-in after its call failed. */
    let status: RunResult;
    const isStatus = (args: readonly string[]): boolean => args[0] === "auth" || args[0] === "login";
    const claudeSays = (authMethod: string): RunResult => result({ exitCode: authMethod === "none" ? 1 : 0, stdout: JSON.stringify({ authMethod }) });

    describe.each(["claude-cli", "antigravity-cli"] as const)("from %s", (engine) => {
      const signedOut = engine === "claude-cli" ? claudeSays("none") : result({ exitCode: 1 });
      const signedIn = engine === "claude-cli" ? claudeSays("claude.ai") : result();
      const statusArgs = engine === "claude-cli" ? ["auth", "status"] : ["login", "--status"];
      const call = () => callEngine(deps(), ctx(1), req({ engine }));

      const failsWith = (failure: RunResult): void => {
        h.claude = (c) => (isStatus(c.args) ? status : failure);
        h.agy = h.claude;
      };

      it.each([
        ["an error", result({ exitCode: 1, stderr: PRIVATE })],
        ["no answer in time", result({ timedOut: true, exitCode: null })],
        ["something else than an answer", result({ stdout: PRIVATE })],
      ])("is a lost sign-in when the tool says so itself (%s)", async (_what, failure) => {
        failsWith(failure);
        status = signedOut;
        const err: unknown = await call().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SignInLostError);
        expect(err).toMatchObject({ engine, message: "The CLI is not signed in." });
        expect(h.calls.filter((c) => isStatus(c.args)).map((c) => c.args)).toEqual([statusArgs]);
        expect(ledger()).toEqual(["auth"]);
        expect(used()).toBe(1);
      });

      it.each([
        ["somebody is signed in", signedIn],
        ["the tool doesn't say", result({ exitCode: 3, stdout: "garbage" })],
        ["the tool takes too long", result({ timedOut: true, exitCode: null })],
      ])("is an ordinary failure when %s", async (_what, says) => {
        failsWith(result({ exitCode: 1, stderr: PRIVATE }));
        status = says;
        await expect(call()).rejects.toBeInstanceOf(EngineFailedError);
        expect(ledger()).toEqual(["failed", "failed"]);
      });
    });

    it("asks nothing after a stop", async () => {
      const stop = new AbortController();
      h.claude = () => {
        stop.abort();
        return result({ aborted: true, exitCode: null });
      };
      await expect(callEngine(deps(), ctx(), req({ signal: stop.signal }))).rejects.toBeInstanceOf(EngineFailedError);
      expect(h.calls).toHaveLength(1);
    });
  });

  it("won't call Claude while usage credits are on, and spends no budget", async () => {
    h.claudeUsage = { ensure: () => Promise.resolve("on") };
    h.agy = () => agyOk({ caption: "G" });
    const err: unknown = await callEngine(deps(), ctx(), req()).catch((e: unknown) => e);
    // Work waits for this one, so no fallback may take it for an engine that can't start.
    expect(err).toBeInstanceOf(WorkPausedError);
    expect(err).not.toBeInstanceOf(EngineSetupError);
    expect(err).toMatchObject({ engine: "claude-cli", reason: "extra-usage", counted: false });
    expect(used()).toBe(0);
    expect(h.calls).toEqual([]);
    // Gemini has nothing to do with it.
    await expect(callEngine(deps(), ctx(), req({ engine: "antigravity-cli" }))).resolves.toEqual({ caption: "G" });
  });

  it("looks at usage credits before every try, and goes on when nobody can tell", async () => {
    let says: "on" | "unknown" | null = null;
    const signals: (AbortSignal | undefined)[] = [];
    h.claudeUsage = {
      ensure: (signal) => {
        signals.push(signal);
        return Promise.resolve(says);
      },
    };
    const stop = new AbortController();
    h.claude = () => {
      says = says === null ? "unknown" : "on";
      return claudeOk({ nope: true });
    };
    await expect(callEngine(deps(), ctx(), req({ signal: stop.signal }))).rejects.toMatchObject({ reason: "extra-usage" });
    expect(ledger()).toEqual(["bad-output", "bad-output"]);
    expect(signals).toEqual([stop.signal, stop.signal, stop.signal]);
  });

  it("calls nothing and spends no budget when the app closes while it looks at usage credits", async () => {
    const stop = new AbortController();
    h.claudeUsage = {
      ensure: () => {
        stop.abort();
        return Promise.resolve(null);
      },
    };
    await expect(callEngine(deps(), ctx(), req({ signal: stop.signal }))).rejects.toThrow("the app is shutting down");
    expect(used()).toBe(0);
    expect(ledger()).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("won't call agy unless paid credits are confirmed off, and spends no budget", async () => {
    h.agyConfig = JSON.stringify({ userSettings: { useAiCredits: true } });
    await expect(callEngine(deps(), ctx(), req({ engine: "antigravity-cli" }))).rejects.toBeInstanceOf(EngineSetupError);
    h.agyConfig = "{}";
    await expect(callEngine(deps(), ctx(), req({ engine: "antigravity-cli" }))).rejects.toBeInstanceOf(EngineSetupError);
    expect(used()).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it.each([
    ["the other paid credits switch is on", { agySettings: JSON.stringify({ useG1Credits: true }) }],
    ["the other settings file is broken", { agySettings: "{oops" }],
    ["it uses an API key", { agySettings: JSON.stringify({ modelProvider: "gemini" }) }],
    ["it uses a Google Cloud account", { agyConfig: JSON.stringify({ userSettings: { useAiCredits: false, enableAdc: true } }) }],
  ])("won't call agy when %s", async (_label, files) => {
    Object.assign(h, files);
    await expect(callEngine(deps(), ctx(), req({ engine: "antigravity-cli" }))).rejects.toThrow(/Gemini was not called/);
    expect(used()).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("checks the billing settings again before a retry", async () => {
    h.agy = (call) => {
      if (call.args[0] === "login") return result();
      h.agySettings = JSON.stringify({ useG1Credits: true });
      return result({ timedOut: true, exitCode: null });
    };
    await expect(callEngine(deps(), ctx(), req({ engine: "antigravity-cli" }))).rejects.toBeInstanceOf(EngineSetupError);
    expect(h.calls.filter((c) => c.args[0] === "-p")).toHaveLength(1);
  });

  it("starts Claude in the app's own folder on every try, and gives agy no Claude folder", async () => {
    let n = 0;
    h.claude = () => (++n < 2 ? claudeOk({ nope: true }) : claudeOk({ caption: "second time" }));
    h.agy = () => agyOk({ caption: "G" });
    await callEngine(deps(), ctx(), req());
    await callEngine(deps(), ctx(), req({ engine: "antigravity-cli" }));
    const folder = claudeSignInDir(h.dataDir);
    expect(h.calls.map((c) => [c.command, c.claudeFolder])).toEqual([
      ["/bin/claude", folder],
      ["/bin/claude", folder],
      ["/bin/agy", undefined],
    ]);
  });

  it("says so when a CLI is missing, and spends no budget", async () => {
    await expect(callEngine({ ...deps(), claudeStart: () => Promise.resolve(null) }, ctx(), req())).rejects.toBeInstanceOf(EngineSetupError);
    await expect(callEngine({ ...deps(), findExecutable: () => Promise.resolve(null) }, ctx(), req({ engine: "antigravity-cli" }))).rejects.toBeInstanceOf(EngineSetupError);
    expect(used()).toBe(0);
  });

  it("falls back to Claude when Gemini isn't ready", () => {
    expect(chooseEngine("antigravity-cli", readyReport(false))).toMatchObject({ engine: "claude-cli" });
    expect(chooseEngine("antigravity-cli", readyReport(true))).toEqual({ engine: "antigravity-cli", fallbackReason: null });
  });
});
