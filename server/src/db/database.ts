import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Node's built-in SQLite (no native add-on to compile, so `npm install` works on
 * Windows and macOS without build tools).
 */
export type Db = DatabaseSync;

/** Opens (or creates) the app database. Pass ":memory:" in tests. */
export function openDatabase(file: string): Db {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 5000");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** Runs `fn` inside BEGIN/COMMIT, rolling back if it throws. */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // SQLite may already have rolled back on its own; the original error matters.
    }
    throw err;
  }
}
