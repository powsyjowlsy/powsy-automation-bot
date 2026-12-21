import path from "node:path";
import { createCheckRunner } from "./checks/startup.js";
import { defaultRepoRoot, loadConfig } from "./config.js";
import { appendLog } from "./db/botLog.js";
import { openDatabase } from "./db/database.js";
import { runMigrations } from "./db/migrations.js";
import { findExecutable, runProcess } from "./proc/run.js";
import { newSessionToken } from "./security/localGuard.js";
import { APP_NAME, buildServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env, defaultRepoRoot());
  const db = openDatabase(path.join(config.dataDir, "powsy.sqlite"));

  let closing = false;
  let dbClosed = false;
  const closeDb = (): void => {
    if (dbClosed) return;
    dbClosed = true;
    db.close();
  };

  try {
    const applied = runMigrations(db);
    if (applied.length > 0) {
      appendLog(db, { bot: "system", level: "info", message: `Database updated (migrations ${applied.join(", ")}).` });
    }

    const checks = createCheckRunner({
      env: process.env,
      platform: process.platform,
      findExecutable: (name) => findExecutable(name, { env: process.env, platform: process.platform }),
      run: runProcess,
    });

    const report = await checks.run();
    for (const c of report.checks) {
      if (c.status !== "ok") appendLog(db, { bot: "system", level: c.status === "fail" ? "error" : "warn", message: `${c.label}: ${c.detail}` });
    }
    appendLog(db, {
      bot: "system",
      level: report.ready ? "info" : "warn",
      message: report.ready ? "Startup checks passed." : "Startup checks found problems. Claude jobs stay off until they are fixed.",
    });

    const app = await buildServer({
      port: config.port,
      db,
      token: newSessionToken(),
      checks,
      webDistDir: config.webDistDir,
    });

    const shutdown = (signal: string): void => {
      if (closing) return;
      closing = true;
      console.log(`\n${signal} received, shutting down.`);
      app
        .close()
        .catch((err: unknown) => {
          console.error("Error while closing the server:", err);
        })
        .finally(() => {
          closeDb();
          process.exit(0);
        });
    };
    process.once("SIGINT", () => {
      shutdown("SIGINT");
    });
    process.once("SIGTERM", () => {
      shutdown("SIGTERM");
    });

    await app.listen({ host: config.host, port: config.port });
    console.log(`${APP_NAME} is running at http://${config.host}:${config.port}`);
    if (!report.ready) console.warn("Some startup checks failed. Open the page above to see how to fix them.");
  } catch (err) {
    closeDb();
    throw err;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
