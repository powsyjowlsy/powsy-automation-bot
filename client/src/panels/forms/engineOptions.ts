import { ENGINE_IDS, type EngineId } from "@powsy/shared";
import type { Choice } from "../fields";

const SHORT: Readonly<Record<EngineId, string>> = { "claude-cli": "Claude", "antigravity-cli": "Gemini (agy)" };

export const ENGINE_CHOICES: readonly Choice<EngineId>[] = ENGINE_IDS.map((id) => ({ value: id, label: SHORT[id] }));
