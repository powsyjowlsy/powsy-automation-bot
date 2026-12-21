import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLog, recentLogs } from "../src/db/botLog.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { MIGRATIONS, runMigrations } from "../src/db/migrations.js";
import { logEngineReport } from "../src/engines/logReport.js";
import { loadBotSettings, saveBotSettings } from "../src/settings/botSettings.js";
import { DEFAULT_RVS, DEFAULT_SCHEDULER } from "@powsy/shared";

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
    for (const t of ["videos", "video_facts", "edit_briefs", "edits", "seo_rules", "captions", "schedule_rules", "posts", "jobs", "bot_log", "bot_settings", "transcripts"]) {
      expect(tables).toContain(t);
    }
  });

  it("upgrades a phase 1 database without touching its rows", () => {
    const first = MIGRATIONS[0];
    if (first === undefined) throw new Error("no migrations");
    expect(runMigrations(db, [first])).toEqual([1]);
    appendLog(db, { bot: "system", level: "info", message: "from phase 1" });
    expect(runMigrations(db)).toEqual(MIGRATIONS.slice(1).map((m) => m.id));
    expect(recentLogs(db, 5).map((l) => l.message)).toEqual(["from phase 1"]);
    const cols = db.prepare("SELECT name FROM pragma_table_info('videos')").all().map((c) => String(c["name"]));
    expect(cols).toEqual(expect.arrayContaining(["audio_path", "batch_tag"]));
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

describe("logEngineReport", () => {
  it("logs problems and a summary for each check run", () => {
    runMigrations(db);
    const base = { checkedAt: "2026-12-21T00:00:00.000Z", engines: { "claude-cli": true, "antigravity-cli": false }, transcription: false };
    logEngineReport(db, {
      ...base,
      ready: false,
      checks: [
        { id: "ffmpeg", label: "FFmpeg is installed", required: true, status: "fail", detail: "missing", fix: null },
        { id: "whisper", label: "Local Whisper", required: false, status: "warn", detail: "not set up", fix: null },
      ],
    });
    logEngineReport(db, { ...base, ready: true, checks: [] });
    const logs = recentLogs(db, 10);
    expect(logs.map((l) => l.message)).toEqual([
      "Engine check passed. Bots can run.",
      "Engine check found problems. Bots stay off until they are fixed.",
      "Local Whisper: not set up",
      "FFmpeg is installed: missing",
    ]);
    expect(logs.map((l) => l.level)).toEqual(["info", "warn", "warn", "error"]);
  });
});

describe("bot settings", () => {
  beforeEach(() => {
    runMigrations(db);
  });

  it("returns defaults until something is saved", () => {
    const s = loadBotSettings(db, "rvs");
    expect(s).toMatchObject({ source: "default", savedWasInvalid: false, updatedAt: null });
    expect(s.params).toEqual(DEFAULT_RVS);
  });

  it("saves valid settings and reads them back", () => {
    const now = new Date("2026-12-21T01:00:00Z");
    const res = saveBotSettings(db, "rvs", { ...DEFAULT_RVS, strictness: "blocking" }, now);
    expect(res.ok).toBe(true);
    const s = loadBotSettings(db, "rvs");
    expect(s.source).toBe("saved");
    expect(s.params.strictness).toBe("blocking");
    expect(s.updatedAt).toBe(now.toISOString());
  });

  it("rejects invalid settings with field paths and writes nothing", () => {
    const res = saveBotSettings(db, "scheduler", { ...DEFAULT_SCHEDULER, maxPostsPerDay: 0, timezone: "Nowhere/City" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.issues.map((i) => i.path).sort()).toEqual(["maxPostsPerDay", "timezone"]);
    expect(loadBotSettings(db, "scheduler").source).toBe("default");
  });

  it("falls back to defaults, without deleting the row, when saved settings no longer validate", () => {
    db.prepare("INSERT INTO bot_settings (bot_id, params_json, updated_at) VALUES (?, ?, ?)").run("rvs", '{"enabled":"yes"}', "t");
    const s = loadBotSettings(db, "rvs");
    expect(s).toMatchObject({ source: "default", savedWasInvalid: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM bot_settings").get()).toEqual({ n: 1 });
  });
});
