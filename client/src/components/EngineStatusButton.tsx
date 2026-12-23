import type { ReactElement } from "react";
import { CheckIcon, FailIcon, WarnIcon, WorkingIcon } from "../icons";
import { useAppStore } from "../store/useAppStore";

export function EngineStatusButton({ onOpen, className = "button button-quiet" }: { readonly onOpen?: () => void; readonly className?: string }): ReactElement {
  const report = useAppStore((s) => s.engines);
  const error = useAppStore((s) => s.enginesError);
  const busy = useAppStore((s) => s.enginesBusy);
  const held = useAppStore((s) => (s.connections?.hold ?? null) !== null);
  const setOpenModal = useAppStore((s) => s.setOpenModal);

  let icon = <WorkingIcon className="icon" />;
  let text = "Checking engines";
  if (held) {
    icon = <WarnIcon className="icon icon-warn" />;
    text = "Work paused";
  } else if (report !== null && busy === null) {
    icon = report.ready ? <CheckIcon className="icon icon-ok" /> : <FailIcon className="icon icon-fail" />;
    text = report.ready ? "Engines ready" : "Engines need fixing";
  } else if (error !== null && busy === null) {
    icon = <WarnIcon className="icon icon-warn" />;
    text = "Engines unknown";
  }

  return (
    <button
      type="button"
      className={className}
      aria-haspopup="dialog"
      onClick={() => {
        onOpen?.();
        setOpenModal({ kind: "engines" });
      }}
    >
      {icon}
      <span>{text}</span>
    </button>
  );
}
