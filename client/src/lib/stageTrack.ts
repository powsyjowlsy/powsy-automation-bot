import { BATCH_STAGES, BOT_REGISTRY, type Batch, type BatchStage } from "@powsy/shared";

/**
 * How one stage of a batch stands.
 * - waiting: step-by-step mode stopped before this stage; Continue starts it.
 */
export type StageStatus = "done" | "current" | "waiting" | "failed" | "todo";

export interface StageStep {
  readonly stage: BatchStage;
  readonly label: string;
  readonly status: StageStatus;
}

const LABEL: Readonly<Record<BatchStage, string>> = {
  loader: BOT_REGISTRY.loader.name,
  editor: BOT_REGISTRY.editor.name,
  rvs: BOT_REGISTRY.rvs.name,
  seo: BOT_REGISTRY.seo.name,
  scheduler: BOT_REGISTRY.scheduler.name,
  manager: BOT_REGISTRY.manager.name,
  finished: "Finished",
};

const AT_CURRENT: Readonly<Record<Batch["state"], StageStatus>> = {
  running: "current",
  waiting: "waiting",
  failed: "failed",
  done: "done",
};

/** The batch's stages in order, each marked by where the batch is. */
export function stageSteps(batch: Batch): StageStep[] {
  const at = BATCH_STAGES.indexOf(batch.stage);
  return BATCH_STAGES.map((stage, i) => ({
    stage,
    label: LABEL[stage],
    status: i < at ? "done" : i === at ? AT_CURRENT[batch.state] : "todo",
  }));
}
