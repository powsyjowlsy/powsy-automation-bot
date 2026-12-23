import type { Batch } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { stageSteps } from "../src/lib/stageTrack";

function batch(stage: Batch["stage"], state: Batch["state"]): Batch {
  return {
    id: "b1",
    state,
    stage,
    executionMode: "run-all",
    affiliateMode: false,
    videoIds: ["v1"],
    cliCallsUsed: 0,
    cliCallsBudget: 40,
    audit: null,
    note: null,
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
  };
}

const statuses = (b: Batch): string[] => stageSteps(b).map((s) => s.status);

describe("stageSteps", () => {
  it("lists every batch stage in order with its label", () => {
    expect(stageSteps(batch("loader", "running")).map((s) => s.label)).toEqual(["Loader", "Video Editor", "RVS Revise", "SEO Caption", "Scheduler", "Bot Manager", "Finished"]);
  });

  it("marks earlier stages done and the current one running", () => {
    expect(statuses(batch("scheduler", "running"))).toEqual(["done", "done", "done", "done", "current", "todo", "todo"]);
  });

  it("marks the next stage as waiting for Continue in step-by-step mode", () => {
    expect(statuses(batch("seo", "waiting"))).toEqual(["done", "done", "done", "waiting", "todo", "todo", "todo"]);
  });

  it("marks the stage that stopped as failed", () => {
    expect(statuses(batch("seo", "failed"))).toEqual(["done", "done", "done", "failed", "todo", "todo", "todo"]);
  });

  it("marks every stage done when the batch is done", () => {
    expect(statuses(batch("finished", "done"))).toEqual(["done", "done", "done", "done", "done", "done", "done"]);
  });
});
