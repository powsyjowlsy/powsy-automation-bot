import { ENGINE_IDS, ENGINE_LABELS, type EngineCheck, type EngineReport } from "@powsy/shared";
import { useEffect, useRef, type ReactElement } from "react";
import { CheckIcon, FailIcon, RefreshIcon, WarnIcon } from "../icons";
import { formatManila } from "../lib/format";
import { useKeepFocus } from "../lib/useKeepFocus";
import { useAppStore } from "../store/useAppStore";
import { ConnectionCard } from "./ConnectionCard";
import { InstallTool, useToolStatus } from "./InstallTool";
import { Modal } from "./Modal";

const STATUS_TEXT: Record<EngineCheck["status"], string> = { ok: "OK", warn: "Warning", fail: "Needs fixing" };

function StatusIcon({ status }: { readonly status: EngineCheck["status"] }): ReactElement {
  if (status === "ok") return <CheckIcon className="icon icon-ok" />;
  if (status === "warn") return <WarnIcon className="icon icon-warn" />;
  return <FailIcon className="icon icon-fail" />;
}

function EngineList({ report }: { readonly report: EngineReport }): ReactElement {
  const items = [
    ...ENGINE_IDS.map((id) => ({ key: id, label: ENGINE_LABELS[id], on: report.engines[id] })),
    { key: "hearing", label: "Video listening (Gemini)", on: report.transcription },
  ];
  return (
    <ul className="engine-list" aria-label="Engines">
      {items.map((i) => (
        <li key={i.key} className={i.on ? undefined : "off"}>
          {i.on ? <CheckIcon className="icon icon-ok" /> : <WarnIcon className="icon icon-warn" />}
          <span>
            {i.label}: {i.on ? "ready" : "off"}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** How a row says what to do. `installs`: with the install button, or the official page. */
type Remedy = "fix" | "installs" | "comes-with-ffmpeg";

function CheckRow({ check, remedy }: { readonly check: EngineCheck; readonly remedy: Remedy }): ReactElement {
  const box = useRef<HTMLLIElement>(null);
  const label = useRef<HTMLParagraphElement>(null);
  const installState = useToolStatus("ffmpeg")?.state ?? "idle";
  const focus = useKeepFocus(box, label, `${remedy}/${installState}`);
  return (
    <li ref={box} className="check" {...focus}>
      <StatusIcon status={check.status} />
      <div className="check-body">
        <p ref={label} className="check-label" tabIndex={-1}>
          {check.label}
          {!check.required && <span className="muted small"> (optional)</span>}
          <span className="visually-hidden">: {STATUS_TEXT[check.status]}</span>
        </p>
        <p className="check-detail">{check.detail}</p>
        {remedy === "installs" && <InstallTool tool="ffmpeg" otherwise={check.fix} standsAlone />}
        {remedy === "comes-with-ffmpeg" && <p className="check-fix">It comes with FFmpeg.</p>}
        {remedy === "fix" && check.fix !== null && <p className="check-fix">{check.fix}</p>}
      </div>
    </li>
  );
}

function CheckList({ report }: { readonly report: EngineReport }): ReactElement {
  // One install brings both programs, so only the first missing one gets the button.
  const missing = report.checks.filter((c) => (c.id === "ffmpeg" || c.id === "ffprobe") && c.missing === true);
  return (
    <ul className="check-list">
      {report.checks.map((c) => (
        <CheckRow key={c.id} check={c} remedy={c === missing[0] ? "installs" : missing.includes(c) ? "comes-with-ffmpeg" : "fix"} />
      ))}
    </ul>
  );
}

export function EnginesModal({ onClosed }: { readonly onClosed: () => void }): ReactElement {
  const report = useAppStore((s) => s.engines);
  const error = useAppStore((s) => s.enginesError);
  const busy = useAppStore((s) => s.enginesBusy);
  const checkEngines = useAppStore((s) => s.checkEngines);
  const refreshConnections = useAppStore((s) => s.refreshConnections);
  const connectionsError = useAppStore((s) => s.connectionsError);
  const loadConnections = useAppStore((s) => s.loadConnections);

  // A lost or changed account only shows after the tools are asked again.
  useEffect(() => {
    void refreshConnections();
  }, [refreshConnections]);

  return (
    <Modal title="AI Engines" onClosed={onClosed}>
      <div className="modal-body">
        {connectionsError !== null && (
          <p className="inline-error" role="alert">
            <FailIcon className="icon" />
            <span>{connectionsError}</span>
          </p>
        )}
        {ENGINE_IDS.map((id) => (
          <ConnectionCard key={id} engine={id} />
        ))}
        {error !== null && (
          <p className="inline-error" role="alert">
            <FailIcon className="icon" />
            <span>{error}</span>
          </p>
        )}
        {report === null && error === null && <p className="muted">Running checks...</p>}
        {report !== null && (
          <>
            <p className={report.ready ? "summary summary-ok" : "summary summary-fail"} role="status">
              {report.ready ? <CheckIcon className="icon" /> : <FailIcon className="icon" />}
              <span>
                {report.ready
                  ? "Everything required is in place. Bots can run."
                  : "Fix the items marked below. Bots stay off until the required ones pass."}
              </span>
            </p>
            <EngineList report={report} />
            <CheckList report={report} />
            <p className="muted small">Last checked {formatManila(report.checkedAt)} (Manila time)</p>
          </>
        )}
      </div>
      <div className="modal-foot">
        <div className="foot-group">
          <button
            type="button"
            className="button button-secondary"
            onClick={() => {
              void checkEngines("deep").then(loadConnections);
            }}
            disabled={busy !== null}
            aria-busy={busy === "deep"}
            aria-describedby="test-gemini-note"
          >
            {busy === "deep" ? "Testing Gemini..." : "Test Gemini"}
          </button>
          <span id="test-gemini-note" className="muted small">
            Test Gemini uses one agy call on your Google AI plan.
          </span>
        </div>
        <button
          type="button"
          className="button"
          onClick={() => {
            void checkEngines("refresh").then(refreshConnections);
          }}
          disabled={busy !== null}
          aria-busy={busy === "refresh"}
        >
          <RefreshIcon className="icon" />
          <span>{busy === "refresh" ? "Checking..." : "Check again"}</span>
        </button>
      </div>
    </Modal>
  );
}
