import { BATCH_STAGES, BOT_IDS, type Batch, type BatchStage, type BotId, type FindingSeverity, type ManagerAuditReport, type VideoAsset } from "@powsy/shared";

export function countFindings(audit: ManagerAuditReport | null, severity: FindingSeverity): number {
  return audit?.findings.filter((f) => f.severity === severity).length ?? 0;
}

/** The short result shown on each bot's canvas node, or null when there is nothing to say yet. */
export function canvasBadges(
  batch: Pick<Batch, "state" | "stage" | "videoIds" | "audit"> | null,
  videos: readonly Pick<VideoAsset, "id" | "status">[],
): Record<BotId, string | null> {
  const badges = Object.fromEntries(BOT_IDS.map((id) => [id, null])) as Record<BotId, string | null>;
  if (batch === null) return badges;

  const past = (stage: BatchStage): boolean => batch.state === "done" || BATCH_STAGES.indexOf(batch.stage) > BATCH_STAGES.indexOf(stage);
  const inBatch = new Set(batch.videoIds);
  const own = videos.filter((v) => inBatch.has(v.id));

  // With none of its videos listed (still loading, or the request failed) a count would say 0 wrongly.
  const known = own.length > 0 || batch.videoIds.length === 0;

  if (known && past("loader")) badges.loader = `${String(own.filter((v) => v.status !== "failed").length)} loaded`;
  if (known && past("seo")) {
    const review = own.filter((v) => v.status === "needs_review").length;
    const captioned = own.filter((v) => v.status === "ready" || v.status === "posted").length;
    badges.seo = review > 0 ? `${String(review)} need review` : `${String(captioned)} captioned`;
  }
  if (past("scheduler")) badges.scheduler = "Scheduled";
  if (batch.audit !== null) {
    const blocking = countFindings(batch.audit, "blocking");
    const warnings = countFindings(batch.audit, "warning");
    if (blocking > 0) badges.manager = `${String(blocking)} to fix`;
    else if (warnings > 0) badges.manager = `${String(warnings)} ${warnings === 1 ? "warning" : "warnings"}`;
    else badges.manager = "All clear";
    if (batch.state === "done" && batch.audit.ok) badges.posting = "Ready to hand over";
  }
  return badges;
}
