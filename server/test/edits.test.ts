import { BATCH_STAGES, DEFAULT_MANAGER, VideoEditSummarySchema, type EditPlan, type EditResult, type EditReview, type ReviewOutcome } from "@powsy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db/database.js";
import { runMigrations } from "../src/db/migrations.js";
import {
  countReEdits,
  createEdit,
  editsForVideo,
  failEdit,
  finalEdit,
  latestClipEdit,
  renderingEdits,
  setEditResult,
  setEditReview,
} from "../src/media/edits.js";
import { insertVideo } from "../src/media/videos.js";
import { createBatch, getBatch, setBatchProgress } from "../src/pipeline/batches.js";

const NOW = new Date("2026-12-21T02:00:00.000Z");
let db: Db;
let batchA: string;
let batchB: string;

function video(id: string, sha: string): void {
  insertVideo(db, { id, originalName: `${id}.mp4`, sha256: sha.repeat(64), storedPath: `/x/${id}.mp4`, sizeBytes: 1, durationMs: 10_000, width: 1080, height: 1920, batchTag: null }, NOW);
}

const newBatch = (): string => createBatch(db, { videoIds: ["v1", "v2"], manager: DEFAULT_MANAGER, affiliateMode: false }, NOW);

const plan = (mode: EditPlan["mode"] = "edit"): EditPlan => ({
  version: 1,
  mode,
  width: 1080,
  height: 1920,
  fps: 30,
  trim: "normal",
  startAtMs: 0,
  captions: null,
  keeps: mode === "edit" ? [{ from: 0, to: 300 }] : [],
  sourceDurationMs: 10_000,
  cutCount: mode === "edit" ? 2 : 0,
  cutMs: mode === "edit" ? 1500 : 0,
  reason: null,
});

const made: EditResult = { durationMs: 8500, width: 1080, height: 1920, sizeBytes: 1234, hasAudio: true, captionsWanted: false, captionsBurned: false, notes: ["A note."] };
const review = (outcome: ReviewOutcome): EditReview => ({ outcome, engine: null, problems: [], change: null, at: NOW.toISOString() });

const add = (videoId: string, batchId: string, mode: EditPlan["mode"] = "edit") => createEdit(db, { videoId, batchId, plan: plan(mode), state: "rendering" }, NOW);
const clip = (id: string): void => {
  setEditResult(db, id, { outputPath: `/data/edited/${id}.mp4`, result: made }, NOW);
};

beforeEach(() => {
  db = openDatabase(":memory:");
  runMigrations(db);
  video("v1", "a");
  video("v2", "b");
  batchA = newBatch();
  batchB = newBatch();
});
afterEach(() => {
  db.close();
});

describe("batch stage", () => {
  it.each(BATCH_STAGES)("keeps %s through a round trip, and the old column holds only its own names", (stage) => {
    setBatchProgress(db, batchA, stage, "running", NOW);
    expect(getBatch(db, batchA)?.stage).toBe(stage);
    const row = db.prepare("SELECT stage, pipeline_stage FROM batches WHERE id = ?").get(batchA);
    expect(row?.["pipeline_stage"]).toBe(stage);
    expect(row?.["stage"]).toBe(stage === "editor" || stage === "rvs" ? "loader" : stage);
  });

  it("starts a new batch at the Loader in both columns", () => {
    expect(db.prepare("SELECT stage, pipeline_stage FROM batches WHERE id = ?").get(batchA)).toEqual({ stage: "loader", pipeline_stage: "loader" });
  });
});

describe("edits", () => {
  it("creates a row in the given state and reads its plan back", () => {
    const e = add("v1", batchA);
    expect(e).toMatchObject({ videoId: "v1", batchId: batchA, attempt: 1, state: "rendering", outputPath: null, result: null, review: null, error: null, createdAt: NOW.toISOString() });
    expect(e.plan).toEqual(plan());
  });

  it("counts attempts across batches, per video", () => {
    expect([add("v1", batchA), add("v1", batchA), add("v1", batchB), add("v2", batchB)].map((e) => e.attempt)).toEqual([1, 2, 3, 1]);
  });

  it("refuses two rows with the same attempt", () => {
    add("v1", batchA);
    const insert = db.prepare("INSERT INTO edits (id, video_id, attempt, status, created_at, updated_at) VALUES ('dup', 'v1', 1, 'passed', 't', 't')");
    expect(() => insert.run()).toThrow(/UNIQUE/);
  });

  it("refuses a plan that doesn't fit the schema, writing nothing", () => {
    expect(() => createEdit(db, { videoId: "v1", batchId: batchA, plan: { ...plan(), cutMs: -1 }, state: "rendering" }, NOW)).toThrow();
    expect(editsForVideo(db, "v1", 20)).toEqual([]);
  });

  it("stores the finished clip and waits for review", () => {
    const e = add("v1", batchA);
    clip(e.id);
    expect(editsForVideo(db, "v1", 20)[0]).toMatchObject({ state: "reviewing", outputPath: `/data/edited/${e.id}.mp4`, result: made });
  });

  it.each([
    ["passed", "passed"],
    ["off", "passed"],
    ["failed", "failed"],
    ["unreviewed", "failed"],
    ["revise", "failed"],
  ] as const)("a review that ends %s leaves the edit %s", (outcome, state) => {
    const e = add("v1", batchA);
    setEditReview(db, e.id, review(outcome), NOW);
    const stored = editsForVideo(db, "v1", 1)[0];
    expect(stored).toMatchObject({ state, review: review(outcome) });
    expect(VideoEditSummarySchema.safeParse({ attempt: stored?.attempt, mode: stored?.plan.mode, state: stored?.state, outcome: stored?.review?.outcome }).success).toBe(true);
  });

  it("records a failed render with a clipped error and no clip", () => {
    const e = add("v1", batchA);
    failEdit(db, e.id, "x".repeat(5000), NOW);
    const stored = editsForVideo(db, "v1", 1)[0];
    expect(stored).toMatchObject({ state: "failed", outputPath: null, review: null });
    expect(stored?.error?.length).toBe(2000);
  });

  it("finds the newest clip and the final edit of one batch", () => {
    expect(finalEdit(db, "v1", batchA)).toBeNull();
    const first = add("v1", batchA);
    clip(first.id);
    const failed = add("v1", batchA);
    failEdit(db, failed.id, "boom", NOW);
    add("v1", batchA); // still rendering
    const other = add("v1", batchB);
    clip(other.id);
    expect(latestClipEdit(db, "v1", batchA)?.id).toBe(first.id);
    expect(finalEdit(db, "v1", batchA)?.id).toBe(first.id);
    expect(latestClipEdit(db, "v2", batchA)).toBeNull();
  });

  it("counts an unchanged original as final but not as a clip", () => {
    const e = add("v1", batchA, "original");
    expect(finalEdit(db, "v1", batchA)?.id).toBe(e.id);
    expect(latestClipEdit(db, "v1", batchA)).toBeNull();
  });

  it("lists a video's edits newest first, clamping the limit", () => {
    add("v1", batchA);
    add("v1", batchB);
    add("v1", batchB);
    expect(editsForVideo(db, "v1", 2).map((e) => e.attempt)).toEqual([3, 2]);
    expect(editsForVideo(db, "v1", 0).map((e) => e.attempt)).toEqual([3]);
    expect(editsForVideo(db, "v1", 1000).length).toBe(3);
  });

  it("lists only this batch's rows that are still rendering", () => {
    const done = add("v1", batchA);
    clip(done.id);
    const open = add("v1", batchA);
    add("v1", batchB);
    expect(renderingEdits(db, "v1", batchA).map((e) => e.id)).toEqual([open.id]);
  });

  it("counts re-edits from this batch's clips only", () => {
    expect(countReEdits(db, "v1", batchA)).toBe(0);
    clip(add("v1", batchB).id);
    clip(add("v1", batchA).id);
    expect(countReEdits(db, "v1", batchA)).toBe(0);
    clip(add("v1", batchA).id);
    failEdit(db, add("v1", batchA).id, "boom", NOW);
    add("v1", batchA, "original");
    expect(countReEdits(db, "v1", batchA)).toBe(1);
  });
});
