import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { logStatusReport } from "../src/checks/logReport.js";
import { appendLog, recentLogs } from "../src/db/botLog.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { MIGRATIONS, runMigrations } from "../src/db/migrations.js";

let db: Db;

beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => {
  db.close();
});

describe("runMigrations", () => {
  it("applies every migration once and is idempotent", () => {
    expect(runMigrations(db)).toEqual(MIGRATIONS.map((m) => m.id));
    expect(runMigrations(db)).toEqual([]);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => String(t["name"]));
    for (const t of ["videos", "video_facts", "edit_briefs", "edits", "seo_rules", "captions", "schedule_rules", "posts", "jobs", "bot_log"]) {
      expect(tables).toContain(t);
    }
  });

  it("refuses a database newer than the app", () => {
    runMigrations(db);
    db.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(99, "future", "x");
    expect(() => runMigrations(db)).toThrow(/Update the app/);
  });

  it("rolls back a failing migration", () => {
    const bad = [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: "bad", sql: "CREATE TABLE ok_part (x INTEGER) STRICT; THIS IS NOT SQL;" }];
    runMigrations(db);
    expect(() => runMigrations(db, bad)).toThrow();
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE name = 'ok_part'").get();
    expect(exists).toBeUndefined();
  });

  it("enforces the schema's checks", () => {
    runMigrations(db);
    const now = new Date().toISOString();
    expect(() =>
      db
        .prepare("INSERT INTO videos (id, original_name, sha256, stored_path, size_bytes, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run("v1", "a.mp4", "short", "/x", 1, "queued", now, now),
    ).toThrow();
    expect(() =>
      db.prepare("INSERT INTO jobs (id, bot, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run("j1", "hacker", "queued", now, now),
    ).toThrow();
  });
});

describe("bot log", () => {
  it("stores and returns newest first, clamping the limit", () => {
    runMigrations(db);
    appendLog(db, { bot: "system", level: "info", message: "first" }, new Date("2026-12-21T00:00:00Z"));
    appendLog(db, { bot: "loader", level: "warn", message: "second" }, new Date("2026-12-21T00:00:01Z"));
    appendLog(db, { bot: "system", level: "info", message: "   " });
    const logs = recentLogs(db, 10_000);
    expect(logs.map((l) => l.message)).toEqual(["second", "first"]);
    expect(recentLogs(db, 0)).toHaveLength(1);
  });

  it("treats message text as data, not SQL", () => {
    runMigrations(db);
    appendLog(db, { bot: "system", level: "info", message: "'); DROP TABLE bot_log; --" });
    expect(recentLogs(db, 5)[0]?.message).toBe("'); DROP TABLE bot_log; --");
  });
});

describe("logStatusReport", () => {
  it("logs problems and a summary for each check run", () => {
    runMigrations(db);
    logStatusReport(db, {
      checkedAt: "x",
      ready: false,
      checks: [{ id: "ffmpeg", label: "FFmpeg is installed", status: "fail", detail: "missing", fix: null }],
    });
    logStatusReport(db, { checkedAt: "y", ready: true, checks: [] });
    expect(recentLogs(db, 10).map((l) => l.message)).toEqual([
      "System check passed. Claude jobs can run.",
      "System check found problems. Claude jobs stay off until they are fixed.",
      "FFmpeg is installed: missing",
    ]);
  });
});
