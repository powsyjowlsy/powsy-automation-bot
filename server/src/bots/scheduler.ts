import type { Platform, SchedulerParams } from "@powsy/shared";
import { addDays, parseHhMm, toLocal, weekday, weekdayName, zonedToUtc, type LocalDate } from "./zonedTime.js";

/*
 * Scheduler bot. Deterministic: same settings, clock and existing posts give the same plan.
 *
 * - A slot is one of the daily times on an active day, in the schedule's time zone.
 * - Each video takes one slot. Its first platform posts at the slot time; each next
 *   platform posts platformStaggerMinutes later.
 * - maxPostsPerDay counts per platform: with 3 and 4 platforms, each feed gets at
 *   most 3 posts a day. Only the earliest maxPostsPerDay slots of a day are used.
 * - Slots less than LEAD_MINUTES away are skipped, so there is time to upload.
 * - A slot is taken when any of its platform times already holds a planned post.
 *   next-open moves on to the next free slot; manual leaves the video unscheduled
 *   for the user to place, and the Manager flags it.
 */

export const LEAD_MINUTES = 15;
const HORIZON_DAYS = 366;

export interface ExistingPost {
  readonly platform: Platform;
  readonly scheduledAtUtc: Date;
}

export interface PlannedTime {
  readonly platform: Platform;
  readonly at: Date;
  /** "Mon 18:00 after office" */
  readonly localLabel: string;
}

export type SlotResult =
  | { readonly videoId: string; readonly scheduled: true; readonly times: readonly PlannedTime[] }
  | { readonly videoId: string; readonly scheduled: false; readonly reason: string };

interface Candidate {
  readonly date: LocalDate;
  readonly label: string;
  readonly times: readonly PlannedTime[];
}

const key = (platform: Platform, at: Date): string => `${platform}|${at.toISOString()}`;

function dayKey(platform: Platform, at: Date, timeZone: string): string {
  const l = toLocal(at, timeZone);
  return `${platform}|${l.year}-${l.month}-${l.day}`;
}

function* candidates(params: SchedulerParams, platforms: readonly Platform[], now: Date): Generator<Candidate> {
  const tz = params.timezone;
  const slots = [...params.dailySlots].sort((a, b) => a.time.localeCompare(b.time)).slice(0, params.maxPostsPerDay);
  const earliest = now.getTime() + LEAD_MINUTES * 60_000;
  const today = toLocal(now, tz);
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const date = addDays(today, i);
    if (!params.activeDays.includes(weekday(date) as 0 | 1 | 2 | 3 | 4 | 5 | 6)) continue;
    for (const slot of slots) {
      const { hour, minute } = parseHhMm(slot.time);
      const base = zonedToUtc({ ...date, hour, minute }, tz);
      if (base.getTime() < earliest) continue;
      const label = `${weekdayName(date)} ${slot.time} ${slot.label}`.slice(0, 80);
      const times = platforms.map((platform, k) => ({
        platform,
        at: new Date(base.getTime() + k * params.platformStaggerMinutes * 60_000),
        localLabel: label,
      }));
      yield { date, label, times };
    }
  }
}

export function allocateSlots(
  params: SchedulerParams,
  videoIds: readonly string[],
  platforms: readonly Platform[],
  existing: readonly ExistingPost[],
  now: Date,
): SlotResult[] {
  if (platforms.length === 0) return videoIds.map((videoId) => ({ videoId, scheduled: false, reason: "No platform is turned on in Posting settings." }));

  const taken = new Set(existing.map((p) => key(p.platform, p.scheduledAtUtc)));
  const perDay = new Map<string, number>();
  for (const p of existing) {
    const k = dayKey(p.platform, p.scheduledAtUtc, params.timezone);
    perDay.set(k, (perDay.get(k) ?? 0) + 1);
  }

  const isFree = (c: Candidate): boolean =>
    c.times.every((t) => !taken.has(key(t.platform, t.at)) && (perDay.get(dayKey(t.platform, t.at, params.timezone)) ?? 0) < params.maxPostsPerDay);
  const take = (c: Candidate): void => {
    for (const t of c.times) {
      taken.add(key(t.platform, t.at));
      const k = dayKey(t.platform, t.at, params.timezone);
      perDay.set(k, (perDay.get(k) ?? 0) + 1);
    }
  };

  const results: SlotResult[] = [];
  const iterator = candidates(params, platforms, now);
  for (const videoId of videoIds) {
    let placed: Candidate | null = null;
    let collided = false;
    for (let next = iterator.next(); !next.done; next = iterator.next()) {
      if (isFree(next.value)) {
        placed = next.value;
        break;
      }
      if (params.collisionStrategy === "manual") {
        collided = true;
        break;
      }
    }
    if (placed !== null) {
      take(placed);
      results.push({ videoId, scheduled: true, times: placed.times });
    } else {
      results.push({
        videoId,
        scheduled: false,
        reason: collided
          ? "Its slot already has a post, and collisions are set to manual. Pick a time yourself."
          : `No free slot in the next ${HORIZON_DAYS} days.`,
      });
    }
  }
  return results;
}
