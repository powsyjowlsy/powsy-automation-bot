import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLog, eventsAfter, recentLogs } from "../src/db/botLog.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { MIGRATIONS, runMigrations } from "../src/db/migrations.js";
import { logEngineReport } from "../src/engines/logReport.js";
import { loadBotSettings, saveBotSettings } from "../src/settings/botSettings.js";
import { DEFAULT_LOADER, DEFAULT_RVS, DEFAULT_SCHEDULER, DEFAULT_SEO } from "@powsy/shared";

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
    // Written the way phase 1 wrote it: before the kind column existed.
    db.prepare("INSERT INTO bot_log (at, bot, level, message) VALUES (?, 'system', 'warn', 'from phase 1')").run("2026-12-20T00:00:00.000Z");
    expect(runMigrations(db)).toEqual(MIGRATIONS.slice(1).map((m) => m.id));
    expect(recentLogs(db, 5).map((l) => l.message)).toEqual(["from phase 1"]);
    // Old lines get a kind from their level when streamed.
    expect(eventsAfter(db, 0, 5).map((e) => e.kind)).toEqual(["warning"]);
    for (const t of ["batches", "batch_videos", "cli_calls", "video_transcripts", "app_settings", "transcripts"]) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)).toBeDefined();
    }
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

  it("streams a kindless info line as a note, so it changes no bot's state", () => {
    runMigrations(db);
    appendLog(db, { bot: "seo", level: "info", message: "SEO Caption settings saved." });
    appendLog(db, { bot: "seo", level: "warn", message: "careful" });
    appendLog(db, { bot: "seo", level: "error", message: "broke" });
    appendLog(db, { bot: "seo", level: "info", kind: "progress", message: "working" });
    expect(eventsAfter(db, 0, 10).map((e) => e.kind)).toEqual(["note", "warning", "failed", "progress"]);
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
        { id: "agy-credits", label: "Antigravity paid AI credits are off", required: false, status: "warn", detail: "not confirmed", fix: null },
      ],
    });
    logEngineReport(db, { ...base, ready: true, checks: [] });
    const logs = recentLogs(db, 10);
    expect(logs.map((l) => l.message)).toEqual([
      "Engine check passed. Bots can run.",
      "Engine check found problems. Bots stay off until they are fixed.",
      "Antigravity paid AI credits are off: not confirmed",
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

describe("retired settings", () => {
  it("still loads SEO settings saved with the old whisperModel field", () => {
    runMigrations(db);
    const old = { ...DEFAULT_SEO, customRules: ["Keep it short"], whisperModel: "small" };
    db.prepare("INSERT INTO bot_settings (bot_id, params_json, updated_at) VALUES ('seo', ?, ?)").run(JSON.stringify(old), "2026-12-21T00:00:00.000Z");
    const loaded = loadBotSettings(db, "seo");
    expect(loaded.source).toBe("saved");
    expect(loaded.savedWasInvalid).toBe(false);
    expect(loaded.params.customRules).toEqual(["Keep it short"]);
    expect("whisperModel" in loaded.params).toBe(false);
  });
});

describe("retired Loader setting", () => {
  it("keeps the other saved values when the old target shape is still stored", () => {
    runMigrations(db);
    const old = { ...DEFAULT_LOADER, stagingDir: "batches/week1", targetAspectRatio: "16:9" };
    db.prepare("INSERT INTO bot_settings (bot_id, params_json, updated_at) VALUES ('loader', ?, ?)").run(JSON.stringify(old), "2026-12-21T00:00:00.000Z");
    const loaded = loadBotSettings(db, "loader");
    expect(loaded).toMatchObject({ source: "saved", savedWasInvalid: false });
    expect(loaded.params.stagingDir).toBe("batches/week1");
    expect("targetAspectRatio" in loaded.params).toBe(false);
  });
});
