import { access, constants, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { claudeSignInDir, defaultRepoRoot, loadConfig, quotaCheckDir, readAppVersion } from "./config.js";
import { appendLog } from "./db/botLog.js";
import { openDatabase } from "./db/database.js";
import { runMigrations } from "./db/migrations.js";
import { CaptionPreviews } from "./editing/preview.js";
import { createClaudeStarter } from "./engines/claudeStart.js";
import { ClaudeUsage } from "./engines/claudeUsage.js";
import { Connections } from "./engines/connections.js";
import { createEngineMonitor, usesOwnPlan } from "./engines/detect.js";
import { InstallTools } from "./engines/installTools.js";
import { logEngineReport } from "./engines/logReport.js";
import { FontStore } from "./fonts/store.js";
import { afterEngineCheck } from "./pipeline/geminiUse.js";
import { Pipeline } from "./pipeline/orchestrator.js";
import { Worker } from "./pipeline/worker.js";
import { findTool } from "./proc/findTool.js";
import { findWinget, openInstallWindow } from "./proc/installWindow.js";
import { EXIT_FAILED, exitCodeFor, exitIfStuck, explainListenError, ignoreLostOutput, isLauncherMode, onInputEnd, readyLine } from "./proc/launcher.js";
import { childEnv, runProcess } from "./proc/run.js";
import { openSignInWindow } from "./proc/signInWindow.js";
import { onStopRequest } from "./proc/stopSignals.js";
import { newSessionToken } from "./security/localGuard.js";
import { APP_NAME, buildServer } from "./server.js";

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Waits `ms`, or less if the signal fires. Never rejects. */
async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, signal ? { signal } : {});
  } catch {
    // Aborted: the caller checks the signal itself.
  }
}

/** `launched`: started by the small program with the icon, and not from a terminal. */
async function main(launched: boolean): Promise<void> {
  const repoRoot = defaultRepoRoot();
  const config = loadConfig(process.env, repoRoot, launched);
  const appVersion = readAppVersion(repoRoot);
  const db = openDatabase(path.join(config.dataDir, "powsy.sqlite"));

  let closing = false;
  /** Asked again after a wait, because the app can start closing at any time. */
  const isClosing = (): boolean => closing;
  let dbClosed = false;
  const closeDb = (): void => {
    if (dbClosed) return;
    dbClosed = true;
    db.close();
  };

  /** Ends the first check of the tools when the app is closed during it. */
  const starting = new AbortController();
  /** For the launcher. While the app starts there is nothing to wait for; later this is the usual shutdown. */
  let stop = (): void => {
    starting.abort();
    closeDb();
    process.exit(0);
  };
  if (launched) {
    onInputEnd(process.stdin, () => {
      stop();
    });
  }

  try {
    const applied = runMigrations(db);
    if (applied.length > 0) {
      appendLog(db, { bot: "system", level: "info", message: `Database updated (migrations ${applied.join(", ")}).` });
    }

    const now = (): Date => new Date();
    const homeDir = os.homedir();
    const find = (name: string): Promise<string | null> => findTool(name, { env: process.env, platform: process.platform, homeDir, run: runProcess });
    const claudeStart = createClaudeStarter({ env: process.env, folder: claudeSignInDir(config.dataDir), findExecutable: find });
    const readTextFile = (file: string): Promise<string> => readFile(file, "utf8");

    // One for the whole app, so that the cards, the engine check and every call share what Claude said.
    const claudeUsage: ClaudeUsage = new ClaudeUsage({
      db,
      run: runProcess,
      claudeStart,
      folder: quotaCheckDir(config.dataDir),
      mayAsk: () => usesOwnPlan(engines, "claude-cli"),
      now,
    });
    const engines = createEngineMonitor(
      {
        env: process.env,
        platform: process.platform,
        homeDir,
        findExecutable: find,
        claudeStart,
        run: (command, options) => runProcess(command, { signal: starting.signal, ...options }),
        readTextFile,
        extraUsage: () => claudeUsage.extra(),
      },
      (r, accounts, changed) => {
        logEngineReport(db, r);
        afterEngineCheck(db, r, accounts, changed, now());
      },
    );

    // Quick check at startup: no test prompts, so no quota is spent.
    const report = await engines.run({ deep: false });

    const fonts = new FontStore({ builtIn: config.fontsDir, downloaded: path.join(config.dataDir, "fonts") });
    const pipeline = new Pipeline({
      db,
      dataDir: config.dataDir,
      engines,
      fonts,
      run: runProcess,
      findExecutable: find,
      claudeStart,
      claudeUsage,
      fileExists,
      readTextFile,
      homeDir,
      platform: process.platform,
      now,
      sleep,
    });
    const worker = new Worker({ db, pipeline, now });
    const connections = new Connections({
      db,
      engines,
      pipeline,
      worker,
      env: process.env,
      claudeStart,
      claudeUsage,
      findExecutable: find,
      run: runProcess,
      openWindow: openSignInWindow,
      appVersion,
      now,
    });

    const installTools = new InstallTools({
      db,
      engines,
      env: childEnv(process.env),
      findExecutable: find,
      findWinget: () => findWinget({ env: process.env, platform: process.platform }),
      openWindow: openInstallWindow,
      now,
    });

    const app = await buildServer({
      port: config.port,
      db,
      token: newSessionToken(),
      engines,
      clientDistDir: config.clientDistDir,
      dataDir: config.dataDir,
      maxUploadBytes: config.maxUploadBytes,
      run: runProcess,
      findExecutable: find,
      now,
      pipeline,
      kickWorker: () => {
        worker.kick();
      },
      connections,
      installTools,
      fonts,
      previews: new CaptionPreviews({ run: runProcess, findExecutable: find, fonts, tempDir: os.tmpdir() }),
    });

    const shutdown = (signal: string): void => {
      if (closing) return;
      closing = true;
      if (launched) {
        exitIfStuck(() => {
          console.error("Powsy did not close in time, so it was ended.");
          process.exit(EXIT_FAILED);
        });
      }
      console.log(`\n${signal} received, shutting down.`);
      installTools.stop();
      // Both are told before either is waited for: a sign-out that waits for the running step
      // must know that the app is closing when that step is cut off.
      Promise.all([worker.stop(), connections.stop()])
        .then(() => app.close())
        .catch((err: unknown) => {
          console.error("Error while closing the server:", err);
        })
        .finally(() => {
          closeDb();
          process.exit(0);
        });
    };
    onStopRequest(process, shutdown);
    stop = () => {
      shutdown("Request to quit");
    };

    try {
      await app.listen({ host: config.host, port: config.port });
    } catch (err) {
      throw launched ? explainListenError(err, config.port) : err;
    }
    if (isClosing()) return; // It was closed at that very moment. The shutdown does the rest.
    worker.start();
    console.log(`${APP_NAME} is running at http://${config.host}:${config.port}`);
    if (!report.ready) console.warn("Some engine checks failed. Open the page above to see how to fix them.");
    if (launched) console.log(readyLine(config.host, config.port));
  } catch (err) {
    if (isClosing()) return; // Closing got in the way of the start. The shutdown does the rest.
    closeDb();
    throw err;
  }
}

const launched = isLauncherMode(process.argv.slice(2));
if (launched) ignoreLostOutput([process.stdout, process.stderr]);

main(launched).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  // The open input would keep a failed app running, where nobody sees it.
  if (launched) process.exit(exitCodeFor(err));
  process.exitCode = 1;
});
