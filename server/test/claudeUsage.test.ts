import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { quotaCheckDir } from "../src/config.js";
import { ClaudeUsage } from "../src/engines/claudeUsage.js";
import type { RunOptions, RunResult } from "../src/proc/run.js";
import { claudeUsage, createHarness, extraUsage, result, type Harness } from "./harness.js";

/* Nothing here starts a program: the harness answers as Claude Code would. */

const MINUTE = 60_000;
const says = (is_enabled: unknown): RunResult => result({ stdout: claudeUsage({ extra: extraUsage(is_enabled) }) });

let h: Harness;
let usage: ClaudeUsage;
let mayAsk: boolean;
/** Set to make Claude take its time. It ends early when it is told to stop. */
let wait: Promise<void> | null;

async function run(command: string, options: RunOptions): Promise<RunResult> {
  const answer = await h.run(command, options);
  if (wait === null) return answer;
  const stopped = new Promise<"stopped">((resolve) => {
    options.signal?.addEventListener("abort", () => {
      resolve("stopped");
    });
  });
  return (await Promise.race([wait, stopped])) === "stopped" ? result({ exitCode: null, aborted: true }) : answer;
}

const asked = (): number => h.calls.length;
const later = (minutes: number): void => {
  h.clock = new Date(h.clock.getTime() + minutes * MINUTE);
};
const log = (): string[] => h.db.prepare("SELECT message FROM bot_log ORDER BY id").all().map((row) => String(row["message"]));

beforeEach(() => {
  h = createHarness();
  h.claude = () => says(false);
  mayAsk = true;
  wait = null;
  usage = new ClaudeUsage({ db: h.db, run, claudeStart: h.claudeStart, folder: quotaCheckDir(h.dataDir), mayAsk: () => mayAsk, now: () => h.clock });
});
afterEach(() => {
  h.cleanup();
});

describe("what Claude says about the plan", () => {
  it("is not known, and nothing is asked, until somebody wants to know", () => {
    expect(usage.extra()).toBeNull();
    expect(usage.rows()).toBeNull();
    expect(asked()).toBe(0);
  });

  it("holds both what is left and whether usage credits are on", async () => {
    await usage.read();
    expect(usage.extra()).toBe("off");
    expect(usage.rows()?.map((r) => r.window)).toEqual(["5 hours", "Weekly"]);
    h.claude = () => says(true);
    await usage.read();
    expect(usage.extra()).toBe("on");
    expect(h.calls.every((c) => c.args.join(" ") === "-p /usage --output-format stream-json --verbose")).toBe(true);
  });

  it.each<[string, () => RunResult]>([
    ["says nothing about usage credits", () => result({ stdout: claudeUsage() })],
    ["gives an answer that can't be read", () => result({ exitCode: 1, stderr: "Something else" })],
    ["takes too long", () => result({ exitCode: null, timedOut: true })],
  ])("is unknown, not off, when it %s", async (_what, answer) => {
    h.claude = answer;
    expect(await usage.ensure()).toBe("unknown");
    expect(usage.extra()).toBe("unknown");
  });

  it("is unknown when Claude can't be started", async () => {
    h.missing.add("claude");
    expect(await usage.ensure()).toBe("unknown");
    usage = new ClaudeUsage({ db: h.db, run, claudeStart: () => Promise.reject(new Error("no folder")), folder: quotaCheckDir(h.dataDir), mayAsk: () => true, now: () => h.clock });
    expect(await usage.ensure()).toBe("unknown");
    expect(asked()).toBe(0);
  });

  it("is not asked of an account that isn't used through its plan", async () => {
    mayAsk = false;
    expect(await usage.ensure()).toBeNull();
    await usage.read();
    expect(asked()).toBe(0);
  });
});

describe("a recent answer", () => {
  it.each([
    ["off", false],
    ["unknown", "yes"],
  ])("is used again for 10 minutes when it is %s", async (extra, is_enabled) => {
    h.claude = () => says(is_enabled);
    expect(await usage.ensure()).toBe(extra);
    later(9);
    expect(await usage.ensure()).toBe(extra);
    expect(asked()).toBe(1);
    later(1);
    expect(await usage.ensure()).toBe(extra);
    expect(asked()).toBe(2);
  });

  it("counts for no longer when the clock was set back", async () => {
    await usage.ensure();
    later(-60);
    await usage.ensure();
    expect(asked()).toBe(2);
  });

  it("is never used again when it is on, because the user may just have turned it off", async () => {
    h.claude = () => says(true);
    expect(await usage.ensure()).toBe("on");
    expect(await usage.ensure()).toBe("on");
    expect(asked()).toBe(2);
    h.claude = () => says(false);
    expect(await usage.ensure()).toBe("off");
  });

  it.each([
    ["leaves them out", undefined],
    ["has nothing there", null],
    ["has another shape", { enabled: false }],
  ])("no longer counts as on once Claude answers with a report that %s", async (_what, extra) => {
    h.claude = () => says(true);
    expect(await usage.ensure()).toBe("on");
    h.claude = () => result({ stdout: claudeUsage({ extra }) });
    expect(await usage.ensure()).toBe("unknown");
    expect(usage.rows()).toHaveLength(2);
  });

  it("still counts as on when the next question gets no answer, until it is no longer recent", async () => {
    h.claude = () => says(true);
    await usage.ensure();
    h.claude = () => result({ exitCode: 1 });
    later(5);
    expect(await usage.ensure()).toBe("on");
    later(5);
    expect(await usage.ensure()).toBe("unknown");
  });

  it("is kept when the next question is stopped", async () => {
    await usage.ensure();
    later(20);
    wait = new Promise(() => undefined);
    const stop = new AbortController();
    const asking = usage.ensure(stop.signal);
    await expect.poll(asked).toBe(2);
    stop.abort();
    expect(await asking).toBe("off");
    expect(usage.rows()).not.toBeNull();
  });

  it("is forgotten on request", async () => {
    await usage.ensure();
    usage.forget();
    expect(usage.extra()).toBeNull();
    expect(usage.rows()).toBeNull();
    await usage.ensure();
    expect(asked()).toBe(2);
  });
});

describe("a question that used some of the plan", () => {
  it("is thrown away and not asked again, and whether usage credits are on is unknown", async () => {
    h.claude = () => result({ stdout: claudeUsage({ extra: extraUsage(false), cost: { num_turns: 1 } }) });
    expect(await usage.ensure()).toBe("unknown");
    expect(usage.rows()).toBeNull();
    later(60);
    usage.forget();
    expect(await usage.ensure()).toBe("unknown");
    await usage.read();
    expect(asked()).toBe(1);
    expect(log().filter((m) => m.includes("used some of your plan"))).toHaveLength(1);
  });
});

describe("while the account changes", () => {
  it("stops an open question, asks nothing, and starts again afterwards", async () => {
    wait = new Promise(() => undefined);
    const asking = usage.ensure();
    await expect.poll(asked).toBe(1);
    await usage.pause();
    expect(await asking).toBeNull();
    wait = null;
    expect(await usage.ensure()).toBeNull();
    await usage.read();
    expect(asked()).toBe(1);
    usage.resume();
    expect(await usage.ensure()).toBe("off");
    expect(asked()).toBe(2);
  });
});
