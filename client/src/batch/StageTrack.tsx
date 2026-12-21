import type { Batch } from "@powsy/shared";
import type { ReactElement } from "react";
import { CheckIcon, FailIcon, IdleIcon, WorkingIcon } from "../icons";
import { stageSteps, type StageStatus } from "../lib/stageTrack";

const STATUS_WORD: Readonly<Record<StageStatus, string>> = {
  done: "Done",
  current: "Running",
  waiting: "Waits for Continue",
  failed: "Stopped",
  todo: "Not started",
};

function StageMark({ status }: { readonly status: StageStatus }): ReactElement {
  if (status === "done") return <CheckIcon className="icon" />;
  if (status === "current") return <WorkingIcon className="icon spin" />;
  if (status === "waiting") return <IdleIcon className="icon" />;
  if (status === "failed") return <FailIcon className="icon" />;
  return <span className="stage-dot" aria-hidden="true" />;
}

/** The batch stages joined by one track line; the line fills up to the stage the batch is on. */
export function StageTrack({ batch }: { readonly batch: Batch }): ReactElement {
  const steps = stageSteps(batch);
  return (
    <ol className="stage-track" aria-label="Batch stages">
      {steps.map((step) => (
        <li key={step.stage} className={`stage stage-${step.status}`} aria-current={step.status === "current" || step.status === "waiting" ? "step" : undefined}>
          <span className="stage-mark">
            <StageMark status={step.status} />
          </span>
          <span className="stage-text">
            <span className="stage-label">{step.label}</span>
            <span className="stage-status">{STATUS_WORD[step.status]}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
