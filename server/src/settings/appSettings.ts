import { AppSettingsSchema, DEFAULT_APP_SETTINGS, type AppSettings } from "@powsy/shared";
import { z } from "zod";
import type { Db } from "../db/database.js";

const KEY = "app";
const RowSchema = z.object({ value_json: z.string() });

/** App-wide switches. Falls back to defaults when nothing valid is stored. */
export function loadAppSettings(db: Db): AppSettings {
  const raw = db.prepare("SELECT value_json FROM app_settings WHERE key = ?").get(KEY);
  if (raw === undefined) return DEFAULT_APP_SETTINGS;
  try {
    const parsed = AppSettingsSchema.safeParse(JSON.parse(RowSchema.parse(raw).value_json));
    return parsed.success ? parsed.data : DEFAULT_APP_SETTINGS;
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

export type SaveAppSettingsResult =
  | { readonly ok: true; readonly settings: AppSettings }
  | { readonly ok: false; readonly issues: readonly { path: string; message: string }[] };

export function saveAppSettings(db: Db, input: unknown, now: Date = new Date()): SaveAppSettingsResult {
  const parsed = AppSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })) };
  }
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(parsed.data), now.toISOString());
  return { ok: true, settings: parsed.data };
}
