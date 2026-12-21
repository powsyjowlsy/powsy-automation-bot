export const TIME_ZONE = "Asia/Manila";

const dateTime = new Intl.DateTimeFormat("en-PH", { timeZone: TIME_ZONE, dateStyle: "medium", timeStyle: "short" });
const clock = new Intl.DateTimeFormat("en-PH", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** "Dec 21, 2026, 6:00 PM" in Manila time; the input back when it is not a date. */
export function formatManila(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateTime.format(d);
}

/** "18:00:05" in Manila time, for log lines. */
export function formatClock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : clock.format(d);
}

/** "0:58" or "1:02:03" from milliseconds; "Unknown length" for null. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return "Unknown length";
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${String(h)}:${String(m).padStart(2, "0")}:${ss}` : `${String(m)}:${ss}`;
}

const bytes = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 1 });

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${bytes.format(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${bytes.format(n / 1024 / 1024)} MB`;
  return `${bytes.format(n / 1024 / 1024 / 1024)} GB`;
}
