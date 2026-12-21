import { PLATFORM_LABELS, type FindingSeverity, type ManagerAuditReport } from "@powsy/shared";
import type { ReactElement } from "react";
import { BlockIcon, CheckIcon, FailIcon, InfoIcon, WarnIcon } from "../icons";
import { findingKeys, sortFindings } from "../lib/findings";
import { useAppStore } from "../store/useAppStore";

const SEVERITY_WORD: Readonly<Record<FindingSeverity, string>> = {
  blocking: "Blocking",
  warning: "Warning",
  info: "Info",
};

function SeverityIcon({ severity }: { readonly severity: FindingSeverity }): ReactElement {
  if (severity === "blocking") return <BlockIcon className="icon" />;
  if (severity === "warning") return <WarnIcon className="icon" />;
  return <InfoIcon className="icon" />;
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? "" : "s"}`;
}

export function AuditFindings({ audit }: { readonly audit: ManagerAuditReport }): ReactElement {
  const videos = useAppStore((s) => s.videos);
  const findings = sortFindings(audit.findings);
  const keys = findingKeys(findings);
  const blocking = findings.filter((f) => f.severity === "blocking").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const nameOf = (id: string): string => videos.find((v) => v.id === id)?.originalName ?? id;

  return (
    <section className="stack" aria-labelledby="audit-title">
      <h3 id="audit-title" className="section-title">
        Audit
      </h3>
      {audit.ok ? (
        <p className="summary summary-ok">
          <CheckIcon className="icon" />
          <span>Audit passed{warnings > 0 ? ` with ${plural(warnings, "warning")}` : ""}. Posting can go ahead.</span>
        </p>
      ) : (
        <p className="summary summary-fail">
          <FailIcon className="icon" />
          <span>Audit found {plural(blocking, "problem")} to fix before posting.</span>
        </p>
      )}
      {findings.length === 0 ? (
        <p className="field-hint">No findings. Everything the Bot Manager checks looks fine.</p>
      ) : (
        <ul className="finding-list">
          {findings.map((f, n) => (
            <li key={keys[n]} className={`finding finding-${f.severity}`}>
              <SeverityIcon severity={f.severity} />
              <div className="finding-body">
                <p>
                  <span className="finding-severity">{SEVERITY_WORD[f.severity]}:</span> {f.message}
                </p>
                {f.videoId !== null || f.platform !== null ? (
                  <p className="finding-meta">
                    {[f.videoId !== null ? nameOf(f.videoId) : null, f.platform !== null ? PLATFORM_LABELS[f.platform] : null].filter((x) => x !== null).join(", ")}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
