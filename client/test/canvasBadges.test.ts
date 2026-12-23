import { BOT_IDS, type BatchState, type BatchStage, type BotId, type VideoEditSummary, type VideoStatus } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { canvasBadges, countFindings } from "../src/lib/canvasBadges";
import { finding, makeBatch } from "./batchFixtures";

const video = (id: string, status: VideoStatus): { id: string; status: VideoStatus } => ({ id, status });

function report(...findings: ReturnType<typeof finding>[]): NonNullable<ReturnType<typeof makeBatch>["audit"]> {
  return { batchId: "b1", at: "2026-12-21T10:02:00.000Z", ok: findings.every((f) => f.severity !== "blocking"), findings, cliCallsUsed: 1, cliCallsBudget: 40 };
}

const at = (stage: BatchStage, state: BatchState = "running"): ReturnType<typeof makeBatch> => makeBatch({ stage, state, videoIds: ["a", "b", "c", "d", "e"] });

const videos = [
  video("a", "ready"),
  video("b", "posted"),
  video("c", "needs_review"),
  video("d", "failed"),
  video("e", "processing"),
  video("other", "ready"),
  video("other2", "needs_review"),
];

const captioned = videos.map((v) => (v.status === "needs_review" && v.id === "c" ? video("c", "ready") : v));

describe("canvasBadges", () => {
  it("shows no badge at all without a batch", () => {
    expect(canvasBadges(null, videos)).toEqual(Object.fromEntries(BOT_IDS.map((id) => [id, null])));
  });

  it.each<[BatchStage, readonly (BotId)[]]>([
    ["loader", []],
    ["seo", ["loader"]],
    ["scheduler", ["loader", "seo"]],
    ["manager", ["loader", "seo", "scheduler"]],
    ["finished", ["loader", "seo", "scheduler"]],
  ])("badges only the stages left behind when the batch is at %s", (stage, expected) => {
    const badges = canvasBadges(at(stage), videos);
    expect(BOT_IDS.filter((id) => badges[id] !== null)).toEqual(expected);
  });

  it.each<BatchState>(["waiting", "failed"])("still goes by the stage when the batch is %s", (state) => {
    const badges = canvasBadges(at("seo", state), videos);
    expect(badges.loader).toBe("4 loaded");
    expect(badges.seo).toBeNull();
  });

  it("counts every stage as passed once the batch is done", () => {
    const badges = canvasBadges(at("loader", "done"), videos);
    expect(badges.loader).toBe("4 loaded");
    expect(badges.seo).toBe("1 need review");
    expect(badges.scheduler).toBe("Scheduled");
  });

  it("counts only this batch's videos that did not fail as loaded", () => {
    expect(canvasBadges(at("seo"), videos).loader).toBe("4 loaded");
    expect(canvasBadges(at("seo"), [video("d", "failed")]).loader).toBe("0 loaded");
  });

  it("claims no count while none of the batch's videos are listed", () => {
    const badges = canvasBadges(at("finished", "done"), [video("other", "ready")]);
    expect(badges.loader).toBeNull();
    expect(badges.seo).toBeNull();
    expect(badges.scheduler).toBe("Scheduled");
    expect(canvasBadges({ ...at("seo"), videoIds: [] }, []).loader).toBe("0 loaded");
  });

  it("reports videos needing review ahead of the captioned count", () => {
    expect(canvasBadges(at("scheduler"), videos).seo).toBe("1 need review");
    expect(canvasBadges(at("scheduler"), [...videos.slice(0, 4), video("e", "needs_review")]).seo).toBe("2 need review");
  });

  it("counts ready and posted videos as captioned", () => {
    expect(canvasBadges(at("scheduler"), captioned).seo).toBe("3 captioned");
  });

  it("gives the editor and RVS nothing without any edit data", () => {
    const badges = canvasBadges(at("finished", "done"), videos);
    expect(badges.editor).toBeNull();
    expect(badges.rvs).toBeNull();
  });

  type Outcome = VideoEditSummary["outcome"];
  const edited = (id: string, outcome: Outcome, over: Partial<VideoEditSummary> = {}, status: VideoStatus = "ready") => ({
    ...video(id, status),
    edit: { attempt: 1, mode: "edit", state: outcome === "passed" || outcome === "off" ? "passed" : "failed", outcome, ...over } satisfies VideoEditSummary,
  });

  it.each<[BatchStage, string | null, string | null]>([
    ["editor", null, null],
    ["rvs", "1 edited", null],
    ["seo", "1 edited", "1 passed"],
  ])("badges the editor and RVS once the batch is past them (%s)", (stage, editor, rvs) => {
    const badges = canvasBadges(at(stage), [edited("a", "passed")]);
    expect(badges.editor).toBe(editor);
    expect(badges.rvs).toBe(rvs);
  });

  it("counts edited clips of this batch's videos that did not fail", () => {
    const own = [edited("a", "passed"), edited("b", "passed"), edited("c", null, {}, "failed"), edited("other", "passed"), video("e", "processing")];
    const badges = canvasBadges(at("finished", "done"), own);
    expect(badges.editor).toBe("2 edited");
    expect(badges.rvs).toBe("2 passed");
  });

  it("says Unchanged when no clip was edited", () => {
    const badges = canvasBadges(at("finished", "done"), [edited("a", "off", { mode: "original" }), edited("b", "off", { mode: "original" })]);
    expect(badges.editor).toBe("Unchanged");
    expect(badges.rvs).toBe("Not reviewed");
  });

  it("counts failed and unreviewed clips as to check", () => {
    const badges = canvasBadges(at("seo"), [edited("a", "failed"), edited("b", "unreviewed"), edited("c", "passed")]);
    expect(badges.rvs).toBe("2 to check");
  });

  it("counts a clip whose re-edit failed as to check", () => {
    expect(canvasBadges(at("seo"), [edited("a", null, { attempt: 2 })]).rvs).toBe("1 to check");
  });

  it("counts passed clips when only some reviews were off", () => {
    expect(canvasBadges(at("seo"), [edited("a", "passed"), edited("b", "off")]).rvs).toBe("1 passed");
  });

  it.each([
    ["3 to fix", [finding("warning", "w"), finding("blocking", "1"), finding("blocking", "2"), finding("blocking", "3")]],
    ["1 to fix", [finding("blocking", "1")]],
    ["1 warning", [finding("warning", "w"), finding("info", "i")]],
    ["2 warnings", [finding("warning", "w"), finding("warning", "x")]],
    ["All clear", [finding("info", "i")]],
    ["All clear", []],
  ])("gives the Bot Manager %s", (text, findings) => {
    expect(canvasBadges(makeBatch({ stage: "manager", audit: report(...findings) }), []).manager).toBe(text);
  });

  it("gives the Bot Manager nothing before the audit", () => {
    expect(canvasBadges(at("finished", "done"), videos).manager).toBeNull();
  });

  it("says ready to hand over only for a done batch with a passing audit", () => {
    const ready = makeBatch({ state: "done", stage: "finished", audit: report(finding("warning", "w")) });
    expect(canvasBadges(ready, []).posting).toBe("Ready to hand over");
    expect(canvasBadges({ ...ready, audit: report(finding("blocking", "b")) }, []).posting).toBeNull();
    expect(canvasBadges({ ...ready, audit: null }, []).posting).toBeNull();
    expect(canvasBadges({ ...ready, state: "running" }, []).posting).toBeNull();
  });
});

describe("countFindings", () => {
  it("counts one severity and treats a missing audit as none", () => {
    const audit = report(finding("blocking", "1"), finding("warning", "2"), finding("warning", "3"));
    expect(countFindings(audit, "warning")).toBe(2);
    expect(countFindings(audit, "blocking")).toBe(1);
    expect(countFindings(null, "blocking")).toBe(0);
  });
});
