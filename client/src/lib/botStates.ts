import { BOT_IDS, type Batch, type BotId, type BotState, type EventKind, type PipelineEvent } from "@powsy/shared";

const STATE_FOR: Readonly<Record<EventKind, BotState>> = {
  queued: "idle",
  started: "working",
  progress: "working",
  done: "done",
  warning: "warning",
  failed: "error",
};

function isBot(source: PipelineEvent["bot"]): source is BotId {
  return source !== "system";
}

/**
 * Each bot's state from the live log: its newest event at or after the current batch
 * started decides it. With no batch every bot is idle.
 *
 * "Working" shows only while the batch is running. The server streams info lines that carry
 * no kind (such as "settings saved") as progress, and the phase-5 bots log a single progress
 * line, so outside a running batch a progress event does not mean work is going on.
 */
export function deriveBotStates(events: readonly PipelineEvent[], batch: Pick<Batch, "createdAt" | "state"> | null): Record<BotId, BotState> {
  const states = Object.fromEntries(BOT_IDS.map((id) => [id, "idle"])) as Record<BotId, BotState>;
  if (batch === null) return states;
  const since = Date.parse(batch.createdAt);
  const newest = new Map<BotId, PipelineEvent>();
  for (const e of events) {
    if (!isBot(e.bot) || Date.parse(e.at) < since) continue;
    const seen = newest.get(e.bot);
    if (seen === undefined || e.id > seen.id) newest.set(e.bot, e);
  }
  for (const [bot, e] of newest) {
    const state = STATE_FOR[e.kind];
    states[bot] = state === "working" && batch.state !== "running" ? "idle" : state;
  }
  return states;
}
