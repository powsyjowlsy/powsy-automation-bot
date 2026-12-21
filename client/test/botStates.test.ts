import type { Batch, PipelineEvent } from "@powsy/shared";
import { describe, expect, it } from "vitest";
import { deriveBotStates } from "../src/lib/botStates";

const BATCH_AT = "2026-12-21T10:00:00.000Z";
const batch = { createdAt: BATCH_AT } as Pick<Batch, "createdAt">;

function ev(id: number, bot: PipelineEvent["bot"], kind: PipelineEvent["kind"], at = "2026-12-21T10:00:05.000Z"): PipelineEvent {
  return { id, at, bot, kind, level: "info", message: "m", videoId: null };
}

describe("deriveBotStates", () => {
  it("shows every bot idle with no batch", () => {
    const s = deriveBotStates([ev(1, "seo", "started")], null);
    expect(Object.values(s)).toEqual(["idle", "idle", "idle", "idle", "idle", "idle", "idle"]);
    expect(Object.keys(s)).toEqual(["loader", "editor", "rvs", "seo", "scheduler", "manager", "posting"]);
  });

  it("maps each event kind to a state", () => {
    const s = deriveBotStates(
      [ev(1, "loader", "started"), ev(2, "seo", "progress"), ev(3, "scheduler", "done"), ev(4, "manager", "warning"), ev(5, "posting", "failed"), ev(6, "rvs", "queued")],
      batch,
    );
    expect(s).toMatchObject({ loader: "working", seo: "working", scheduler: "done", manager: "warning", posting: "error", rvs: "idle", editor: "idle" });
  });

  it("ignores events from before the batch started", () => {
    const s = deriveBotStates([ev(1, "loader", "failed", "2026-12-21T09:59:59.999Z")], batch);
    expect(s.loader).toBe("idle");
  });

  it("counts an event at the exact start time", () => {
    expect(deriveBotStates([ev(1, "loader", "done", BATCH_AT)], batch).loader).toBe("done");
  });

  it("lets the newest event by id win, whatever the input order", () => {
    const s = deriveBotStates([ev(9, "seo", "done"), ev(3, "seo", "started")], batch);
    expect(s.seo).toBe("done");
  });

  it("skips system lines", () => {
    const s = deriveBotStates([ev(1, "system", "failed")], batch);
    expect(Object.values(s).every((v) => v === "idle")).toBe(true);
  });
});
