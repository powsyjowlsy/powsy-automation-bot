import { BOT_REGISTRY, type BotId, type BotParamsMap } from "@powsy/shared";
import { z } from "zod";
import type { Db } from "../db/database.js";

export interface LoadedSettings<K extends BotId> {
  readonly bot: K;
  readonly params: BotParamsMap[K];
  /** "saved" when the stored settings were used, "default" otherwise. */
  readonly source: "saved" | "default";
  /**
   * True when settings were stored but no longer pass the schema (for example after
   * an update changed a range). The stored row is left untouched; defaults are used
   * until the user saves again.
   */
  readonly savedWasInvalid: boolean;
  readonly updatedAt: string | null;
}

const RowSchema = z.object({ params_json: z.string(), updated_at: z.string() });

export function loadBotSettings<K extends BotId>(db: Db, bot: K): LoadedSettings<K> {
  const def = BOT_REGISTRY[bot];
  const raw = db.prepare("SELECT params_json, updated_at FROM bot_settings WHERE bot_id = ?").get(bot);
  if (raw === undefined) {
    return { bot, params: def.defaults, source: "default", savedWasInvalid: false, updatedAt: null };
  }
  const row = RowSchema.parse(raw);
  let json: unknown;
  try {
    json = JSON.parse(row.params_json);
  } catch {
    json = undefined;
  }
  const parsed = def.schema.safeParse(json);
  return parsed.success
    ? { bot, params: parsed.data, source: "saved", savedWasInvalid: false, updatedAt: row.updated_at }
    : { bot, params: def.defaults, source: "default", savedWasInvalid: true, updatedAt: row.updated_at };
}

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

export type SaveResult<K extends BotId> =
  | { readonly ok: true; readonly settings: LoadedSettings<K> }
  | { readonly ok: false; readonly issues: readonly FieldIssue[] };

/** Validates against the bot's schema and saves. Nothing is written when validation fails. */
export function saveBotSettings<K extends BotId>(db: Db, bot: K, input: unknown, now: Date = new Date()): SaveResult<K> {
  const parsed = BOT_REGISTRY[bot].schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
    };
  }
  const at = now.toISOString();
  db.prepare(
    `INSERT INTO bot_settings (bot_id, params_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(bot_id) DO UPDATE SET params_json = excluded.params_json, updated_at = excluded.updated_at`,
  ).run(bot, JSON.stringify(parsed.data), at);
  return {
    ok: true,
    settings: { bot, params: parsed.data, source: "saved", savedWasInvalid: false, updatedAt: at },
  };
}
