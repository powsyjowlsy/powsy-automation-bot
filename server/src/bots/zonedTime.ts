/*
 * Wall-clock time in an IANA time zone, using only Intl.DateTimeFormat parts.
 * Days are stepped as calendar dates (Date.UTC on year/month/day+1), never by adding
 * 86,400,000 ms to an instant, so DST changes and leap seconds can't shift a slot.
 */

export interface LocalDate {
  readonly year: number;
  /** 1..12 */
  readonly month: number;
  readonly day: number;
}

export interface LocalDateTime extends LocalDate {
  readonly hour: number;
  readonly minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** The wall-clock date and time of `instant` in `timeZone`. */
export function toLocal(instant: Date, timeZone: string): LocalDateTime & { readonly second: number } {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(instant)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  const get = (k: string): number => {
    const v = parts[k];
    if (v === undefined || !Number.isFinite(v)) throw new Error(`Intl did not return ${k} for ${timeZone}`);
    return v;
  };
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** Offset of `timeZone` from UTC at `instant`, in minutes (Manila is +480). */
export function offsetMinutes(instant: Date, timeZone: string): number {
  const l = toLocal(instant, timeZone);
  const asUtc = Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second);
  const whole = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtc - whole) / 60_000);
}

/**
 * The UTC instant of a wall-clock time in `timeZone`. A time skipped by a DST jump
 * (02:30 on a spring-forward night) resolves to the same distance past the jump;
 * a repeated time (fall-back) resolves to its first occurrence.
 */
export function zonedToUtc(t: LocalDateTime, timeZone: string): Date {
  const naive = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute);
  const first = naive - offsetMinutes(new Date(naive), timeZone) * 60_000;
  const second = naive - offsetMinutes(new Date(first), timeZone) * 60_000;
  // For repeated times both candidates are valid; prefer the earlier one.
  const candidates = [first, second].filter((c) => {
    const l = toLocal(new Date(c), timeZone);
    return l.year === t.year && l.month === t.month && l.day === t.day && l.hour === t.hour && l.minute === t.minute;
  });
  if (candidates.length > 0) return new Date(Math.min(...candidates));
  return new Date(Math.max(first, second));
}

export function addDays(d: LocalDate, days: number): LocalDate {
  const x = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return { year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate() };
}

/** Sunday is 0, as in Date#getDay and the Scheduler's activeDays. */
export function weekday(d: LocalDate): number {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export function weekdayName(d: LocalDate): string {
  return WEEKDAYS[weekday(d)] ?? "";
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** "YYYY-MM-DD HH:mm" in `timeZone`, as the Hand to Claude package wants. */
export function formatLocal(instant: Date, timeZone: string): string {
  const l = toLocal(instant, timeZone);
  return `${l.year}-${pad(l.month)}-${pad(l.day)} ${pad(l.hour)}:${pad(l.minute)}`;
}

export function parseHhMm(time: string): { hour: number; minute: number } {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (m?.[1] === undefined || m[2] === undefined) throw new Error(`Bad time ${time}`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}
