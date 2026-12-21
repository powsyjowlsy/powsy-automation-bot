import type { PipelineEvent } from "@powsy/shared";

export const MAX_LOG_LINES = 500;

/**
 * Merges new log lines into the buffer: unique by id, oldest first, newest 500 kept.
 * Gives back the same array when nothing new arrived, so subscribers don't re-render.
 */
export function mergeEvents(current: readonly PipelineEvent[], incoming: readonly PipelineEvent[], max = MAX_LOG_LINES): readonly PipelineEvent[] {
  const byId = new Map<number, PipelineEvent>();
  for (const e of current) byId.set(e.id, e);
  let added = false;
  for (const e of incoming) {
    if (byId.has(e.id)) continue;
    byId.set(e.id, e);
    added = true;
  }
  if (!added) return current;
  const sorted = [...byId.values()].sort((a, b) => a.id - b.id);
  return sorted.length > max ? sorted.slice(sorted.length - max) : sorted;
}

export function lastLogId(events: readonly PipelineEvent[]): number {
  return events.reduce((max, e) => (e.id > max ? e.id : max), 0);
}
