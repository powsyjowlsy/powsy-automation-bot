import { describe, expect, it } from "vitest";
import {
  BOT_IDS,
  BOT_REGISTRY,
  ClaudeHandoffPayloadSchema,
  EventKindSchema,
  DEFAULT_EDITOR,
  DEFAULT_POSTING,
  DEFAULT_RVS,
  DEFAULT_SCHEDULER,
  DEFAULT_SEO,
  EditorParamsSchema,
  LoaderParamsSchema,
  PostStatusSchema,
  PostingParamsSchema,
  RvsParamsSchema,
  SchedulerParamsSchema,
  SeoParamsSchema,
  isValidTimeZone,
} from "../src/index.js";

describe("bot registry", () => {
  it("has the 7 bots of the brief, in pipeline order", () => {
    expect(BOT_IDS).toEqual(["loader", "editor", "rvs", "seo", "scheduler", "manager", "posting"]);
    expect(Object.keys(BOT_REGISTRY)).toEqual([...BOT_IDS]);
  });

  it.each(BOT_IDS)("defaults for %s pass their own schema", (id) => {
    const bot = BOT_REGISTRY[id];
    expect(bot.id).toBe(id);
    expect(bot.schema.safeParse(bot.defaults).success).toBe(true);
  });

  it("only the AI bots default to Claude", () => {
    expect(DEFAULT_RVS.assignedEngine).toBe("claude-cli");
    expect(DEFAULT_SEO.assignedEngine).toBe("claude-cli");
    expect(BOT_IDS.filter((id) => BOT_REGISTRY[id].usesEngine)).toEqual(["rvs", "seo"]);
  });
});

describe("parameter validation", () => {
  it("rejects unknown keys", () => {
    expect(EditorParamsSchema.safeParse({ ...DEFAULT_EDITOR, crf: 18 }).success).toBe(false);
  });

  it("keeps the staging folder inside the data folder", () => {
    const base = BOT_REGISTRY.loader.defaults;
    for (const bad of ["../x", "/etc", "C:\\x", "a/../b", "a//b", ""]) {
      expect(LoaderParamsSchema.safeParse({ ...base, stagingDir: bad }).success, bad).toBe(false);
    }
    expect(LoaderParamsSchema.safeParse({ ...base, stagingDir: "batches/week_1" }).success).toBe(true);
  });

  it("needs even pixel sizes and 30 or 60 fps", () => {
    expect(EditorParamsSchema.safeParse({ ...DEFAULT_EDITOR, resolution: { width: 1081, height: 1920 } }).success).toBe(false);
    expect(EditorParamsSchema.safeParse({ ...DEFAULT_EDITOR, fps: 24 }).success).toBe(false);
    expect(EditorParamsSchema.safeParse({ ...DEFAULT_EDITOR, fps: 60 }).success).toBe(true);
  });

  it("caps RVS loops at 3 and needs min below max", () => {
    expect(RvsParamsSchema.safeParse({ ...DEFAULT_RVS, maxRevisionLoops: 4 }).success).toBe(false);
    const r = RvsParamsSchema.safeParse({ ...DEFAULT_RVS, minDurationSec: 60, maxDurationSec: 30 });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["maxDurationSec"]);
  });

  it("refuses a model hint that looks like a CLI flag", () => {
    expect(SeoParamsSchema.safeParse({ ...DEFAULT_SEO, modelHint: "--dangerously-skip-permissions" }).success).toBe(false);
    expect(SeoParamsSchema.safeParse({ ...DEFAULT_SEO, modelHint: "sonnet" }).success).toBe(true);
  });

  it("only accepts https affiliate links, or a plain code", () => {
    const withLink = (v: string) => ({ ...DEFAULT_SEO, affiliate: { ...DEFAULT_SEO.affiliate, affiliateUrlOrCode: v } });
    expect(SeoParamsSchema.safeParse(withLink("http://example.com/x")).success).toBe(false);
    expect(SeoParamsSchema.safeParse(withLink("javascript:alert(1)")).success).toBe(true); // a "code": never rendered as a link
    expect(SeoParamsSchema.safeParse(withLink("https://example.com/r?id=1")).success).toBe(true);
    expect(SeoParamsSchema.safeParse(withLink("POWSY10")).success).toBe(true);
  });

  it("checks time zones, slot times and duplicates", () => {
    expect(isValidTimeZone("Asia/Manila")).toBe(true);
    expect(isValidTimeZone("Mars/Base")).toBe(false);
    expect(SchedulerParamsSchema.safeParse({ ...DEFAULT_SCHEDULER, timezone: "Mars/Base" }).success).toBe(false);
    expect(SchedulerParamsSchema.safeParse({ ...DEFAULT_SCHEDULER, dailySlots: [{ time: "24:00", label: "x" }] }).success).toBe(false);
    expect(
      SchedulerParamsSchema.safeParse({
        ...DEFAULT_SCHEDULER,
        dailySlots: [
          { time: "12:00", label: "a" },
          { time: "12:00", label: "b" },
        ],
      }).success,
    ).toBe(false);
    expect(SchedulerParamsSchema.safeParse({ ...DEFAULT_SCHEDULER, activeDays: [7] }).success).toBe(false);
  });

  it("needs one platform on and only allows Hand to Claude for now", () => {
    const off = Object.fromEntries(
      Object.entries(DEFAULT_POSTING.platforms).map(([k, v]) => [k, { ...v, enabled: false }]),
    );
    expect(PostingParamsSchema.safeParse({ ...DEFAULT_POSTING, platforms: off }).success).toBe(false);
    expect(PostingParamsSchema.safeParse({ ...DEFAULT_POSTING, deliveryMode: "playwright-mcp" }).success).toBe(false);
  });
});

describe("handoff payload", () => {
  it("accepts a well-formed package", () => {
    const ok = ClaudeHandoffPayloadSchema.safeParse({
      version: 1,
      generatedAt: "2026-12-21T05:00:00.000Z",
      timezone: "Asia/Manila",
      posts: [
        {
          platform: "tiktok",
          filePath: "C:\\clips\\a.mp4",
          caption: "Hello",
          hashtags: ["#fyp"],
          scheduleAtLocal: "2026-12-22 18:00",
          visibility: "scheduled",
          disclosure: null,
        },
      ],
      checklist: ["Open TikTok Studio"],
      promptText: "Upload these posts.",
    });
    expect(ok.success).toBe(true);
  });
});

describe("statuses", () => {
  it("knows every post status the server stores", () => {
    for (const s of ["planned", "ready", "handed", "posted", "failed"]) expect(PostStatusSchema.parse(s)).toBe(s);
  });

  it("has a note kind for log lines that change no bot's state", () => {
    expect(EventKindSchema.parse("note")).toBe("note");
  });
});
