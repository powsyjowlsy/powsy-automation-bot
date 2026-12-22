import type { BotId } from "@powsy/shared";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { deriveBotStates } from "../lib/botStates";
import { useAppStore } from "../store/useAppStore";
import { OfficeBotButtons } from "./OfficeBotButtons";
import { OfficeBotList } from "./OfficeBotList";
import { OfficeBubbles } from "./OfficeBubbles";
import { useOfficeStage } from "./useOfficeStage";

const canDraw = (): boolean => document.createElement("canvas").getContext("2d") !== null;

export function OfficeView(): ReactElement {
  const log = useAppStore((s) => s.log);
  const batch = useAppStore((s) => s.batch);
  const logStatus = useAppStore((s) => s.logStatus);
  const dragActive = useAppStore((s) => s.dragActive);
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  const [supported] = useState(canDraw);
  const wrapRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const states = useMemo(() => deriveBotStates(log, batch), [log, batch]);
  const input = useMemo(
    () => ({
      states,
      batchKey: batch === null ? null : batch.id,
      batchCreatedMs: batch === null ? null : Date.parse(batch.createdAt),
      dragActive,
    }),
    [states, batch, dragActive],
  );
  const { bubbles, place } = useOfficeStage({ wrapRef, stageRef, canvasRef }, input, supported);

  const onOpen = useCallback(
    (id: BotId) => {
      setOpenModal({ kind: "bot", id });
    },
    [setOpenModal],
  );

  return (
    <section className="card" aria-labelledby="office-title">
      <div className="card-head">
        <h2 id="office-title">Office</h2>
        <p className="muted small">Pick a bot to change its settings.</p>
      </div>
      {supported ? (
        <div ref={wrapRef} className="office-wrap">
          <div ref={stageRef} className="office-stage">
            <canvas ref={canvasRef} className="office-canvas" aria-hidden="true" data-frames="0" />
            <OfficeBubbles bubbles={bubbles} onShown={place} />
            <OfficeBotButtons states={states} onOpen={onOpen} />
            {logStatus !== "live" && (
              <p role="status" className="office-banner">
                Live updates paused. Reconnecting.
              </p>
            )}
          </div>
        </div>
      ) : (
        <p className="muted">The office picture can&apos;t be drawn in this browser.</p>
      )}
      <OfficeBotList states={states} onOpen={onOpen} always={!supported} />
    </section>
  );
}
