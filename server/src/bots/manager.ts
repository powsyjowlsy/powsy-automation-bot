import {
  ManagerAuditReportSchema,
  type AffiliateConfig,
  type AuditFinding,
  type EditReview,
  type ManagerAuditReport,
  type ManagerParams,
  type Platform,
  type RvsParams,
  type SchedulerParams,
  type SeoParams,
  type VideoStatus,
} from "@powsy/shared";
import { effectiveMaxChars, fullPostText, hasDisclosure } from "./seo.js";
import { toLocal, weekday } from "./zonedTime.js";

/*
 * Bot Manager QA audit. Deterministic and AI-free, so it costs no quota. Blocking
 * findings stop the Hand to Claude package from being built; warnings are shown.
 */

export interface AuditVideo {
  readonly id: string;
  readonly originalName: string;
  readonly status: VideoStatus;
}

export interface AuditCaption {
  readonly videoId: string;
  readonly platform: Platform;
  readonly caption: string;
  readonly hashtags: readonly string[];
}

export interface AuditPost {
  readonly videoId: string;
  readonly platform: Platform;
  readonly scheduledAtUtc: Date | null;
}

/** What the batch's finished edit of one video says. */
export interface AuditEdit {
  readonly videoId: string;
  readonly review: Pick<EditReview, "outcome" | "problems"> | null;
  /** Null when no captions are missing. Otherwise why they are, or "" when nothing says why. */
  readonly captionsMissing: string | null;
}

export interface AuditInput {
  readonly batchId: string;
  readonly now: Date;
  readonly manager: ManagerParams;
  readonly seo: SeoParams;
  readonly scheduler: SchedulerParams;
  readonly platforms: readonly Platform[];
  /** Present only while Affiliate mode is on. */
  readonly affiliate: AffiliateConfig | null;
  readonly videos: readonly AuditVideo[];
  readonly captions: readonly AuditCaption[];
  readonly posts: readonly AuditPost[];
  readonly edits: readonly AuditEdit[];
  /** "When a review fails": "blocking" stops the posting, "advisory" only warns. */
  readonly rvsStrictness: RvsParams["strictness"];
  /** Ids of videos whose clip to post is no longer on disk. */
  readonly missingFiles: ReadonlySet<string>;
  readonly cliCallsUsed: number;
  readonly cliCallsBudget: number;
}

const clip = (s: string): string => (s.length > 500 ? `${s.slice(0, 497)}...` : s);

function normalizeCopy(text: string): string {
  return text.toLowerCase().replace(/#\S+/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function auditBatch(input: AuditInput): ManagerAuditReport {
  const { manager, platforms } = input;
  const videos = input.videos.filter((v) => v.status !== "failed");
  // Captions of platforms that are switched off are not posted, so they are not checked.
  const captions = input.captions.filter((c) => platforms.includes(c.platform) && videos.some((v) => v.id === c.videoId));
  const findings: AuditFinding[] = [];
  const add = (severity: AuditFinding["severity"], check: string, message: string, videoId: string | null = null, platform: Platform | null = null): void => {
    findings.push({ severity, check, message: clip(message), videoId, platform });
  };
  const nameOf = new Map(input.videos.map((v) => [v.id, v.originalName]));
  const captionOf = (videoId: string, platform: Platform): AuditCaption | undefined =>
    captions.find((c) => c.videoId === videoId && c.platform === platform);
  const postOf = (videoId: string, platform: Platform): AuditPost | undefined =>
    input.posts.find((p) => p.videoId === videoId && p.platform === platform);

  if (input.videos.length === 0) add("blocking", "pipeline", "This batch has no videos.");

  // A failed video is left out of this batch's posts, as the pipeline already did; the
  // others can still go out. Only a batch where every video failed is blocked.
  const everyFailed = input.videos.length > 0 && input.videos.every((v) => v.status === "failed");
  for (const v of input.videos) {
    if (v.status === "failed") {
      add(everyFailed ? "blocking" : "warning", "pipeline", `${v.originalName} failed in an earlier step and is left out. See the Bot log.`, v.id);
    }
    if (v.status === "needs_review") add("warning", "pipeline", `${v.originalName} needs your review before posting.`, v.id);
  }

  if (manager.checks.checkFilesExist) {
    for (const v of videos) {
      if (input.missingFiles.has(v.id)) add("blocking", "checkFilesExist", `The clip for ${v.originalName} is missing on this computer.`, v.id);
    }
  }

  const reviewSeverity = input.rvsStrictness === "blocking" ? "blocking" : "warning";
  for (const v of videos) {
    const edit = input.edits.find((e) => e.videoId === v.id);
    if (edit === undefined) continue;
    if (edit.review?.outcome === "failed") {
      add(reviewSeverity, "checkEdits", `The review found a problem in ${v.originalName}: ${edit.review.problems.map((p) => p.message).join(" ")}`, v.id);
    } else if (edit.review?.outcome === "unreviewed") {
      add(reviewSeverity, "checkEdits", `${v.originalName} could not be reviewed. Watch it before posting.`, v.id);
    }
    if (edit.captionsMissing !== null) {
      add("warning", "checkEdits", `${v.originalName} has no captions on the video. ${edit.captionsMissing}`.trim(), v.id);
    }
  }

  if (manager.checks.checkCaptions) {
    for (const v of videos) {
      for (const p of platforms) {
        const c = captionOf(v.id, p);
        if (c === undefined || c.caption.trim().length === 0) {
          add("blocking", "checkCaptions", `${v.originalName} has no ${p} caption.`, v.id, p);
          continue;
        }
        const length = fullPostText(c.caption, c.hashtags).length;
        const max = effectiveMaxChars(input.seo, p);
        if (length > max) add("blocking", "checkCaptions", `The ${p} post for ${v.originalName} is ${length} characters; the limit is ${max}.`, v.id, p);
        const maxTags = input.seo.platformCaps[p].maxHashtags;
        if (c.hashtags.length > maxTags) add("blocking", "checkCaptions", `The ${p} post for ${v.originalName} has ${c.hashtags.length} hashtags; the limit is ${maxTags}.`, v.id, p);
      }
    }
  }

  if (manager.checks.checkTimes) {
    const tz = input.scheduler.timezone;
    for (const v of videos) {
      for (const p of platforms) {
        const post = postOf(v.id, p);
        if (post?.scheduledAtUtc == null) {
          add("blocking", "checkTimes", `${v.originalName} has no ${p} posting time.`, v.id, p);
          continue;
        }
        if (post.scheduledAtUtc.getTime() <= input.now.getTime()) {
          add("blocking", "checkTimes", `The ${p} time for ${v.originalName} is already past.`, v.id, p);
        } else if (!input.scheduler.activeDays.includes(weekday(toLocal(post.scheduledAtUtc, tz)) as 0)) {
          add("warning", "checkTimes", `The ${p} time for ${v.originalName} falls on a day that is no longer active.`, v.id, p);
        }
      }
    }
  }

  if (manager.checks.checkDuplicateCopy) {
    const byCopy = new Map<string, AuditCaption[]>();
    for (const c of captions) {
      const k = normalizeCopy(c.caption);
      if (k.length === 0) continue;
      byCopy.set(k, [...(byCopy.get(k) ?? []), c]);
    }
    for (const group of byCopy.values()) {
      const videoIds = new Set(group.map((c) => c.videoId));
      if (videoIds.size < 2) continue;
      const names = [...videoIds].map((id) => nameOf.get(id) ?? id).join(", ");
      add("warning", "checkDuplicateCopy", `These videos have the same caption text: ${names}. Platforms may treat repeats as spam.`);
    }
  }

  if (manager.checks.checkAffiliateDisclosure && input.affiliate !== null) {
    for (const c of captions) {
      if (!hasDisclosure(c.caption, input.affiliate.disclosureTag)) {
        add("blocking", "checkAffiliateDisclosure", `The ${c.platform} caption for ${nameOf.get(c.videoId) ?? c.videoId} lacks the disclosure ${input.affiliate.disclosureTag}.`, c.videoId, c.platform);
      }
    }
    if (input.affiliate.productName.length === 0 || input.affiliate.affiliateUrlOrCode.length === 0) {
      add("warning", "checkAffiliateDisclosure", "Affiliate mode is on but the product name or the link/code is empty in SEO Caption settings.");
    }
  }

  if (manager.warnOnSlotVideoMismatch) {
    const perDay = Math.min(input.scheduler.dailySlots.length, input.scheduler.maxPostsPerDay);
    if (videos.length > 0 && videos.length < perDay) {
      add(
        "warning",
        "warnOnSlotVideoMismatch",
        `${perDay} posts a day are set, but this batch has only ${videos.length} video${videos.length === 1 ? "" : "s"}, so it fills less than one day.`,
      );
    }
  }

  if (input.cliCallsUsed >= input.cliCallsBudget) {
    add("info", "quota", `This batch used its whole AI call budget (${input.cliCallsBudget}).`);
  }

  return ManagerAuditReportSchema.parse({
    batchId: input.batchId,
    at: input.now.toISOString(),
    ok: !findings.some((f) => f.severity === "blocking"),
    findings,
    cliCallsUsed: input.cliCallsUsed,
    cliCallsBudget: input.cliCallsBudget,
  });
}
