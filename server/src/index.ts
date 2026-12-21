import { access, constants } from "node:fs/promises";
import path from "node:path";
import { defaultRepoRoot, loadConfig } from "./config.js";
import { appendLog } from "./db/botLog.js";
import { openDatabase } from "./db/database.js";
import { runMigrations } from "./db/migrations.js";
import { createEngineMonitor } from "./engines/detect.js";
import { logEngineReport } from "./engines/logReport.js";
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

    const engines = createEngineMonitor(
      {
        env: process.env,
        platform: process.platform,
        dataDir: config.dataDir,
        findExecutable: (name) => findExecutable(name, { env: process.env, platform: process.platform }),
        run: runProcess,
        fileExists: async (file) => {
          try {
            await access(file, constants.F_OK);
            return true;
          } catch {
            return false;
          }
        },
      },
      (r) => {
        logEngineReport(db, r);
      },
    );

    // Quick check at startup: no test prompts, so no quota is spent.
    const report = await engines.run({ deep: false });

    const app = await buildServer({
      port: config.port,
      db,
      token: newSessionToken(),
      engines,
      clientDistDir: config.clientDistDir,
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
    if (!report.ready) console.warn("Some engine checks failed. Open the page above to see how to fix them.");
  } catch (err) {
    closeDb();
    throw err;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
