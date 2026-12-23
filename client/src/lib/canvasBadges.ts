import { BATCH_STAGES, BOT_IDS, type Batch, type BatchStage, type BotId, type FindingSeverity, type ManagerAuditReport, type VideoAsset, type VideoEditSummary } from "@powsy/shared";

export function countFindings(audit: ManagerAuditReport | null, severity: FindingSeverity): number {
  return audit?.findings.filter((f) => f.severity === severity).length ?? 0;
}

type BadgeVideo = Pick<VideoAsset, "id" | "status"> & { readonly edit?: VideoEditSummary | null };

function editorBadge(edits: readonly VideoEditSummary[]): string {
  const edited = edits.filter((e) => e.mode === "edit").length;
  return edited === 0 ? "Unchanged" : `${String(edited)} edited`;
}

function rvsBadge(edits: readonly VideoEditSummary[]): string {
  // A newest edit that failed with no outcome is a failed re-edit: the clip used instead still has a problem.
  const toCheck = edits.filter((e) => e.outcome === "failed" || e.outcome === "unreviewed" || (e.state === "failed" && e.outcome === null)).length;
  if (toCheck > 0) return `${String(toCheck)} to check`;
  if (edits.every((e) => e.outcome === "off")) return "Not reviewed";
  return `${String(edits.filter((e) => e.outcome === "passed").length)} passed`;
}

/** The short result shown on each bot's canvas node, or null when there is nothing to say yet. */
export function canvasBadges(
  batch: Pick<Batch, "state" | "stage" | "videoIds" | "audit"> | null,
  videos: readonly BadgeVideo[],
): Record<BotId, string | null> {
  const badges = Object.fromEntries(BOT_IDS.map((id) => [id, null])) as Record<BotId, string | null>;
  if (batch === null) return badges;

  const past = (stage: BatchStage): boolean => batch.state === "done" || BATCH_STAGES.indexOf(batch.stage) > BATCH_STAGES.indexOf(stage);
  const inBatch = new Set(batch.videoIds);
  const own = videos.filter((v) => inBatch.has(v.id));

  // With none of its videos listed (still loading, or the request failed) a count would say 0 wrongly.
  const known = own.length > 0 || batch.videoIds.length === 0;

  if (known && past("loader")) badges.loader = `${String(own.filter((v) => v.status !== "failed").length)} loaded`;
  const edits = own.flatMap((v) => (v.status !== "failed" && v.edit ? [v.edit] : []));
  if (edits.length > 0 && past("editor")) badges.editor = editorBadge(edits);
  if (edits.length > 0 && past("rvs")) badges.rvs = rvsBadge(edits);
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
