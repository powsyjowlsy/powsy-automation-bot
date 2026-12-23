import { ENGINE_IDS, ENGINE_LABELS, type EngineCheck, type EngineReport } from "@powsy/shared";
import { useEffect, type ReactElement } from "react";
import { CheckIcon, FailIcon, RefreshIcon, WarnIcon } from "../icons";
import { formatManila } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { ConnectionCard } from "./ConnectionCard";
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

function CheckList({ report }: { readonly report: EngineReport }): ReactElement {
  return (
    <ul className="check-list">
      {report.checks.map((c) => (
        <li key={c.id} className="check">
          <StatusIcon status={c.status} />
          <div className="check-body">
            <p className="check-label">
              {c.label}
              {!c.required && <span className="muted small"> (optional)</span>}
              <span className="visually-hidden">: {STATUS_TEXT[c.status]}</span>
            </p>
            <p className="check-detail">{c.detail}</p>
            {c.fix !== null && <p className="check-fix">{c.fix}</p>}
          </div>
        </li>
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
