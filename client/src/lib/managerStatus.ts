import { BOT_IDS, BOT_REGISTRY, type Batch, type BotId, type BotState } from "@powsy/shared";
import type { LogStatus } from "../store/useAppStore";
import { countFindings } from "./canvasBadges";

export interface ManagerStatus {
  readonly level: "ok" | "warning" | "error";
  readonly text: string;
}

/** The one line the Bot Manager reports: the most serious thing right now. */
export function managerStatus(states: Readonly<Record<BotId, BotState>>, batch: Pick<Batch, "audit"> | null, logStatus: LogStatus): ManagerStatus {
  if (logStatus !== "live") return { level: "warning", text: "Live updates paused" };

  const [first, ...rest] = BOT_IDS.filter((id) => states[id] === "error");
  if (first !== undefined) {
    const others = rest.length === 0 ? "" : ` and ${String(rest.length)} more`;
    return { level: "error", text: `${BOT_REGISTRY[first].name}${others} failed` };
  }

  const audit = batch?.audit ?? null;
  const blocking = countFindings(audit, "blocking");
  if (blocking > 0) return { level: "error", text: `Audit: ${String(blocking)} to fix` };
  const warnings = countFindings(audit, "warning");
  if (warnings > 0) return { level: "warning", text: `Audit: ${String(warnings)} ${warnings === 1 ? "warning" : "warnings"}` };

  return { level: "ok", text: "All ok" };
}
