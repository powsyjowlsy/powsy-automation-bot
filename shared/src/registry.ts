import { z } from "zod";
import {
  DEFAULT_EDITOR,
  DEFAULT_LOADER,
  DEFAULT_MANAGER,
  DEFAULT_POSTING,
  DEFAULT_RVS,
  DEFAULT_SCHEDULER,
  DEFAULT_SEO,
  EditorParamsSchema,
  LoaderParamsSchema,
  ManagerParamsSchema,
  PostingParamsSchema,
  RvsParamsSchema,
  SchedulerParamsSchema,
  SeoParamsSchema,
  type EditorParams,
  type LoaderParams,
  type ManagerParams,
  type PostingParams,
  type RvsParams,
  type SchedulerParams,
  type SeoParams,
} from "./bots.js";

/**
 * The bot roster, in pipeline order. This list is the single source of truth for
 * bot ids: the database stores ids as plain text and the server checks them here,
 * so adding a bot later needs no schema change.
 */
export const BOT_IDS = ["loader", "editor", "rvs", "seo", "scheduler", "manager", "posting"] as const;
export const BotIdSchema = z.enum(BOT_IDS);
export type BotId = z.infer<typeof BotIdSchema>;

/** Bot ids plus "system", for log lines that no bot owns. */
export const LogSourceSchema = z.enum([...BOT_IDS, "system"]);
export type LogSource = z.infer<typeof LogSourceSchema>;

export interface BotParamsMap {
  loader: LoaderParams;
  editor: EditorParams;
  rvs: RvsParams;
  seo: SeoParams;
  scheduler: SchedulerParams;
  manager: ManagerParams;
  posting: PostingParams;
}

export interface BotDefinition<K extends BotId> {
  readonly id: K;
  readonly name: string;
  readonly summary: string;
  /** Does this bot call an AI engine (and so spend subscription quota)? */
  readonly usesEngine: boolean;
  readonly schema: z.ZodType<BotParamsMap[K]>;
  readonly defaults: BotParamsMap[K];
  /**
   * Setting names that older versions saved and this version no longer has. They are
   * dropped when saved settings load, so removing a setting doesn't reset the others.
   */
  readonly retiredKeys: readonly string[];
}

export type BotRegistry = { readonly [K in BotId]: BotDefinition<K> };

export const BOT_REGISTRY: BotRegistry = {
  loader: {
    id: "loader",
    name: "Loader",
    summary: "Takes dropped videos, checks them and pulls out the audio.",
    usesEngine: false,
    schema: LoaderParamsSchema,
    defaults: DEFAULT_LOADER,
    retiredKeys: ["targetAspectRatio"],
  },
  editor: {
    id: "editor",
    name: "Video Editor",
    summary: "Cuts quiet parts, sizes each clip and evens out the loudness with FFmpeg.",
    usesEngine: false,
    schema: EditorParamsSchema,
    defaults: DEFAULT_EDITOR,
    retiredKeys: [],
  },
  rvs: {
    id: "rvs",
    name: "RVS Revise",
    summary: "Reviews each edit and sends it back for another pass when a change would help.",
    usesEngine: true,
    schema: RvsParamsSchema,
    defaults: DEFAULT_RVS,
    retiredKeys: [],
  },
  seo: {
    id: "seo",
    name: "SEO Caption",
    summary: "Has Gemini watch and listen to each video, then writes captions and hashtags.",
    usesEngine: true,
    schema: SeoParamsSchema,
    defaults: DEFAULT_SEO,
    retiredKeys: ["whisperModel"],
  },
  scheduler: {
    id: "scheduler",
    name: "Scheduler",
    summary: "Puts each post in a time slot, in your time zone.",
    usesEngine: false,
    schema: SchedulerParamsSchema,
    defaults: DEFAULT_SCHEDULER,
    retiredKeys: [],
  },
  manager: {
    id: "manager",
    name: "Bot Manager",
    summary: "Runs the pipeline, checks the results and guards your plan's usage.",
    usesEngine: false,
    schema: ManagerParamsSchema,
    defaults: DEFAULT_MANAGER,
    retiredKeys: [],
  },
  posting: {
    id: "posting",
    name: "Posting",
    summary: "Builds the Hand to Claude package for Claude in Chrome.",
    usesEngine: false,
    schema: PostingParamsSchema,
    defaults: DEFAULT_POSTING,
    retiredKeys: [],
  },
};

export function getBot<K extends BotId>(id: K): BotDefinition<K> {
  return BOT_REGISTRY[id];
}
