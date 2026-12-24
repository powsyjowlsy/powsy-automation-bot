/*
 * Opens the sign-in window for real on Windows, with a harmless stand-in in place of Claude
 * and Antigravity, and checks that every way out leaves nothing running. Run by hand from
 * the `server` folder with `npx tsx scripts/window-check.ts`. It shows small windows titled
 * "Powsy test" for about half a minute. It is not part of CI, and it signs nobody in or out.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { childEnv, runProcess } from "../src/proc/run.js";
import {
  CLAUDE_SIGN_IN,
  GEMINI_SIGN_IN,
  openSignInWindow,
  signInWindowDeps,
  type SignInArgs,
  type SignInWindow,
  type SignInWindowDeps,
} from "../src/proc/signInWindow.js";
import { makeStandIn } from "../test/standIn.js";

if (process.platform !== "win32") throw new Error("This check is only for Windows.");

const dir = await mkdtemp(path.join(os.tmpdir(), "powsy window's check "));
const reportFile = path.join(dir, "report.json");
const folder = path.join(dir, "claude-signin");
const token = randomUUID();

/*
 * The stand-in is a copy of Node. Given "auth" or "login" it runs the file of that name in
 * the current folder, which is this. It ends by itself after 8 seconds, whatever happens.
 */
const standIn = `
const fs = require("node:fs");
if (process.argv.includes("--prove")) { process.stdout.write(${JSON.stringify(token)}); process.exit(0); }
process.title = "Powsy test";
const helper = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { stdio: "ignore" });
console.log("Powsy test. This window closes by itself.");
fs.writeFileSync(${JSON.stringify(reportFile)}, JSON.stringify({
  args: process.argv.slice(2), first: require("node:path").basename(process.argv[1]), pid: process.pid, window: process.ppid, helper: helper.pid,
  terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY), folder: process.env.CLAUDE_CONFIG_DIR ?? null, billing: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
}));
setTimeout(() => { helper.kill(); process.exit(0); }, fs.existsSync("short") ? 1000 : 8000);
`;
const ReportSchema = z.strictObject({
  args: z.array(z.string()),
  first: z.string(),
  pid: z.number().int(),
  window: z.number().int(),
  helper: z.number().int(),
  terminal: z.boolean(),
  folder: z.string().nullable(),
  billing: z.string().nullable(),
});
type Report = z.infer<typeof ReportSchema>;

let failures = 0;
const check = (what: string, ok: boolean): void => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures += 1;
};

const launchers: number[] = [];
const deps: SignInWindowDeps = {
  ...signInWindowDeps,
  startLauncher: (command, args, env) => {
    const launcher = signInWindowDeps.startLauncher(command, args, env);
    if (launcher.pid !== undefined) launchers.push(launcher.pid);
    return launcher;
  },
};
const base = { ...process.env, ANTHROPIC_AUTH_TOKEN: "made-up" };

function open(tool: string, args: SignInArgs, timeoutMs = 60_000): SignInWindow {
  return openSignInWindow({ tool, args, env: childEnv(base, args === CLAUDE_SIGN_IN ? folder : undefined), timeoutMs }, deps);
}
async function report(): Promise<Report> {
  for (let i = 0; i < 100; i += 1) {
    const text = await readFile(reportFile, "utf8").catch(() => "");
    if (text.endsWith("}")) return ReportSchema.parse(JSON.parse(text));
    await delay(100);
  }
  throw new Error("The stand-in did not start within 10 seconds.");
}
const running = (pids: readonly number[]): number[] => pids.filter((pid) => deps.isRunning(pid));
/** A process that was just ended can take a moment to go. */
async function allGone(pids: readonly number[]): Promise<boolean> {
  for (let i = 0; i < 20 && running(pids).length > 0; i += 1) await delay(100);
  return running(pids).length === 0;
}
const everything = (r: Report): number[] => [r.window, r.pid, r.helper, ...launchers];

try {
  process.chdir(dir);
  await writeFile("auth", standIn);
  await writeFile("login", standIn);
  const claude = makeStandIn(dir, "claude");
  const agy = makeStandIn(dir, "agy");
  for (const [tool, first, env] of [
    [claude, "auth", childEnv(base, folder)],
    [agy, "login", childEnv(base)],
  ] as const) {
    const res = await runProcess(tool, { args: [first, "--prove"], env, timeoutMs: 10_000 });
    if (res.stdout !== token) throw new Error("This is not the stand-in. Nothing was opened.");
  }
  check("both tools are the stand-in, in a folder with spaces and an apostrophe", true);

  await writeFile("short", "");
  for (const [name, tool, args] of [
    ["Claude", claude, CLAUDE_SIGN_IN],
    ["Gemini", agy, GEMINI_SIGN_IN],
  ] as const) {
    const started = Date.now();
    const window = open(tool, args);
    const seen = await report();
    console.log(`     ${name}: on screen after ${((Date.now() - started) / 1000).toFixed(1)} s`);
    check(`${name}: the exact arguments arrived`, [seen.first, ...seen.args].join(" ") === args.join(" "));
    check(`${name}: a real terminal, no billing variable, the right Claude folder`, seen.terminal && seen.billing === null && seen.folder === (args === CLAUDE_SIGN_IN ? folder : null));
    check(`${name}: "closed" when the tool ends by itself`, (await window.done) === "closed");
    check(`${name}: nothing left running`, await allGone(everything(seen)));
    await rm(reportFile);
  }
  await rm("short");

  const cancelled = open(claude, CLAUDE_SIGN_IN);
  const first = await report();
  check("the tool and its helper are running before the cancel", running(everything(first)).length >= 4);
  cancelled.cancel();
  cancelled.cancel();
  check('cancel: "cancelled"', (await cancelled.done) === "cancelled");
  check("cancel: no window, tool, helper or launcher left", await allGone(everything(first)));
  await rm(reportFile);

  const early = open(claude, CLAUDE_SIGN_IN);
  early.cancel();
  check('cancel before the window is there: "cancelled"', (await early.done) === "cancelled");
  await delay(4_000);
  const late = await readFile(reportFile, "utf8").catch(() => null);
  check("cancel before the window is there: nothing left, nothing opens later", await allGone(late === null ? launchers : everything(ReportSchema.parse(JSON.parse(late)))));
  await rm(reportFile, { force: true });

  const limited = open(claude, CLAUDE_SIGN_IN, 5_000);
  const third = await report();
  check('time limit: "timed-out"', (await limited.done) === "timed-out");
  check("time limit: no window, tool, helper or launcher left", await allGone(everything(third)));
  await rm(reportFile);

  // Without /F this is the same as pressing the window's own close button.
  const byUser = open(claude, CLAUDE_SIGN_IN);
  const fourth = await report();
  await runProcess(path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "taskkill.exe"), { args: ["/PID", String(fourth.window)], timeoutMs: 10_000 });
  check('closed by the user: "closed"', (await byUser.done) === "closed");
  check("closed by the user: no window, tool or launcher left", await allGone([fourth.window, fourth.pid, ...launchers]));
  // A helper can outlive a window the user closes. This one ends by itself.
  await delay(running([fourth.helper]).length > 0 ? 8_000 : 0);
  check("the last helper has ended", await allGone([fourth.helper]));
} finally {
  process.chdir(os.tmpdir());
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(failures === 0 ? "\nAll window checks passed." : `\n${failures} window checks failed.`);
process.exitCode = failures === 0 ? 0 : 1;
