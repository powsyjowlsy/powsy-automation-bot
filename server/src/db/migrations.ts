import { z } from "zod";
import { inTransaction, type Db } from "./database.js";

export interface Migration {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
}

const BOTS = "'loader','frames','editor','rvs','seo','scheduler','manager','posting'";
const PLATFORMS = "'tiktok','facebook','instagram','youtube'";

/**
 * Append-only. Never edit or remove a migration that has shipped; add a new one.
 * Nothing here drops a table.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: "initial schema",
    sql: `
CREATE TABLE videos (
  id            TEXT PRIMARY KEY,
  original_name TEXT NOT NULL CHECK (length(original_name) BETWEEN 1 AND 512),
  sha256        TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
  stored_path   TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
  duration_ms   INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  width         INTEGER CHECK (width IS NULL OR width > 0),
  height        INTEGER CHECK (height IS NULL OR height > 0),
  status        TEXT NOT NULL CHECK (status IN ('queued','processing','ready','needs_review','failed','posted')),
  note          TEXT CHECK (note IS NULL OR length(note) <= 4000),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE video_facts (
  video_id      TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  frames_json   TEXT NOT NULL CHECK (json_valid(frames_json)),
  silences_json TEXT NOT NULL CHECK (json_valid(silences_json)),
  subtitles_srt TEXT,
  created_at    TEXT NOT NULL
) STRICT;

CREATE TABLE edit_briefs (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  prompt      TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 8000),
  is_default  INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX edit_briefs_one_default ON edit_briefs(is_default) WHERE is_default = 1;

CREATE TABLE edits (
  id           TEXT PRIMARY KEY,
  video_id     TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  brief_id     TEXT REFERENCES edit_briefs(id) ON DELETE SET NULL,
  attempt      INTEGER NOT NULL CHECK (attempt >= 1),
  plan_json    TEXT CHECK (plan_json IS NULL OR json_valid(plan_json)),
  output_path  TEXT,
  review_json  TEXT CHECK (review_json IS NULL OR json_valid(review_json)),
  status       TEXT NOT NULL CHECK (status IN ('planning','rendering','reviewing','passed','failed')),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (video_id, attempt)
) STRICT;

CREATE TABLE seo_rules (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('keyword','hashtag','language','example_caption')),
  value       TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 4000),
  created_at  TEXT NOT NULL
) STRICT;

CREATE TABLE captions (
  video_id      TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL CHECK (platform IN (${PLATFORMS})),
  caption       TEXT NOT NULL CHECK (length(caption) BETWEEN 1 AND 5000),
  hashtags_json TEXT NOT NULL CHECK (json_valid(hashtags_json)),
  created_at    TEXT NOT NULL,
  PRIMARY KEY (video_id, platform)
) STRICT;

CREATE TABLE schedule_rules (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  timezone      TEXT NOT NULL DEFAULT 'Asia/Manila',
  slots_json    TEXT NOT NULL CHECK (json_valid(slots_json)),
  days_json     TEXT NOT NULL CHECK (json_valid(days_json)),
  posts_per_day INTEGER NOT NULL CHECK (posts_per_day BETWEEN 1 AND 24),
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE posts (
  id                TEXT PRIMARY KEY,
  video_id          TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  platform          TEXT NOT NULL CHECK (platform IN (${PLATFORMS})),
  scheduled_at_utc  TEXT,
  status            TEXT NOT NULL CHECK (status IN ('planned','ready','handed','posted','failed')),
  handed_at         TEXT,
  posted_at         TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE (video_id, platform)
) STRICT;

CREATE TABLE jobs (
  id          TEXT PRIMARY KEY,
  bot         TEXT NOT NULL CHECK (bot IN (${BOTS})),
  video_id    TEXT REFERENCES videos(id) ON DELETE CASCADE,
  state       TEXT NOT NULL CHECK (state IN ('queued','running','parked','done','failed')),
  attempts    INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  run_after   TEXT,
  lease_until TEXT,
  last_error  TEXT CHECK (last_error IS NULL OR length(last_error) <= 2000),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT;
CREATE INDEX jobs_ready ON jobs(state, run_after);
CREATE UNIQUE INDEX jobs_one_active ON jobs(bot, video_id) WHERE state IN ('queued','running','parked');

CREATE TABLE bot_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  bot       TEXT NOT NULL CHECK (bot IN (${BOTS},'system')),
  level     TEXT NOT NULL CHECK (level IN ('info','warn','error')),
  message   TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  video_id  TEXT REFERENCES videos(id) ON DELETE SET NULL
) STRICT;
CREATE INDEX bot_log_at ON bot_log(at);
`,
  },
  {
    id: 2,
    name: "bot settings and transcripts",
    // Bot ids are plain text here and checked against the registry in @powsy/shared,
    // so a new bot needs no schema change.
    sql: `
CREATE TABLE bot_settings (
  bot_id       TEXT PRIMARY KEY CHECK (length(bot_id) BETWEEN 1 AND 40),
  params_json  TEXT NOT NULL CHECK (json_valid(params_json) AND length(params_json) <= 65536),
  updated_at   TEXT NOT NULL
) STRICT;

CREATE TABLE transcripts (
  video_id      TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  model         TEXT NOT NULL CHECK (model IN ('tiny','base','small','medium')),
  language      TEXT NOT NULL CHECK (length(language) BETWEEN 1 AND 16),
  text          TEXT NOT NULL,
  segments_json TEXT NOT NULL CHECK (json_valid(segments_json)),
  created_at    TEXT NOT NULL
) STRICT;

ALTER TABLE videos ADD COLUMN audio_path TEXT;
ALTER TABLE videos ADD COLUMN batch_tag TEXT CHECK (batch_tag IS NULL OR length(batch_tag) <= 60);
`,
  },
];

function assertOrdered(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.id !== i + 1) throw new Error(`Migration ids must be 1..n in order; found ${m.id} at position ${i + 1}`);
  });
}

/** Applies pending migrations, each in its own transaction. Returns the ids applied. */
export function runMigrations(db: Db, migrations: readonly Migration[] = MIGRATIONS): number[] {
  assertOrdered(migrations);
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT`);

  const appliedRows = z.array(z.object({ id: z.number().int() })).parse(db.prepare("SELECT id FROM schema_migrations").all());
  const applied = new Set(appliedRows.map((r) => r.id));
  const latestKnown = migrations.length;
  const newest = Math.max(0, ...applied);
  if (newest > latestKnown) {
    throw new Error(`Database is at migration ${newest}, but this app only knows ${latestKnown}. Update the app.`);
  }

  const insert = db.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)");
  const done: number[] = [];
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    inTransaction(db, () => {
      db.exec(m.sql);
      insert.run(m.id, m.name, new Date().toISOString());
    });
    done.push(m.id);
  }
  return done;
}
