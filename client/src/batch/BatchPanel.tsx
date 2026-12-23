import { BATCH_STAGES, BOT_REGISTRY, type Batch, type BatchStage } from "@powsy/shared";
import type { ReactElement } from "react";
import { RunEverythingButton } from "../components/TopBar";
import { FailIcon, PlayIcon } from "../icons";
import { formatManila } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { AuditFindings } from "./AuditFindings";
import { HandoffView } from "./HandoffView";
import { StageTrack } from "./StageTrack";

const STATE_WORD: Readonly<Record<Batch["state"], string>> = {
  running: "Running",
  waiting: "Waiting for Continue",
  done: "Finished",
  failed: "Stopped",
};

function stageName(stage: BatchStage): string {
  return stage === "finished" ? "the finish" : BOT_REGISTRY[stage].name;
}

function previousStage(stage: BatchStage): BatchStage | null {
  const i = BATCH_STAGES.indexOf(stage);
  return i > 0 ? (BATCH_STAGES[i - 1] ?? null) : null;
}

function RunActions(): ReactElement {
  const selected = useAppStore((s) => s.selectedVideoIds);
  const busy = useAppStore((s) => s.batchBusy);
  const runBatch = useAppStore((s) => s.runBatch);
  const n = selected.length;
  return (
    <div className="stack">
      <div className="actions">
        <RunEverythingButton className="button batch-run-everything" />
        <button
          type="button"
          className="button button-secondary"
          disabled={busy || n === 0}
          onClick={() => {
            void runBatch(selected);
          }}
        >
          <PlayIcon className="icon" />
          <span>{n === 0 ? "Run selected" : `Run ${String(n)} selected`}</span>
        </button>
      </div>
      <p className="field-hint">
        {n === 0 ? "Run everything takes every waiting video. Tick videos in the list to run only those. " : ""}A video usually takes 3 AI calls: Gemini watches it (about 1 to 3 minutes for a one-minute clip), Claude reviews the edit, and Claude writes the captions.
      </p>
    </div>
  );
}

function BatchDetails({ batch }: { readonly batch: Batch }): ReactElement {
  const busy = useAppStore((s) => s.batchBusy);
  const continueBatch = useAppStore((s) => s.continueBatch);
  const done = previousStage(batch.stage);
  const videos = batch.videoIds.length;
  const ratio = Math.min(batch.cliCallsUsed / batch.cliCallsBudget, 1);
  return (
    <div className="stack">
      <dl className="batch-meta">
        <div>
          <dt>State</dt>
          <dd className={`batch-state batch-state-${batch.state}`}>{STATE_WORD[batch.state]}</dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>{formatManila(batch.createdAt)}</dd>
        </div>
        <div>
          <dt>Videos</dt>
          <dd>{videos}</dd>
        </div>
        <div>
          <dt>AI calls used</dt>
          <dd>
            {batch.cliCallsUsed} of {batch.cliCallsBudget}
          </dd>
        </div>
      </dl>
      <div
        className={`progress${ratio >= 0.8 ? " progress-high" : ""}`}
        role="meter"
        aria-label="AI calls used"
        aria-valuemin={0}
        aria-valuemax={batch.cliCallsBudget}
        aria-valuenow={batch.cliCallsUsed}
        aria-valuetext={`${String(batch.cliCallsUsed)} of ${String(batch.cliCallsBudget)}`}
      >
        <div className="progress-fill" style={{ transform: `scaleX(${String(ratio)})` }} />
      </div>
      <StageTrack batch={batch} />
      {batch.state === "waiting" ? (
        <div className="stack">
          <p className="field-hint">
            Step-by-step mode{done !== null ? `: ${stageName(done)} is done` : ""}. Press Continue to start {stageName(batch.stage)}.
          </p>
          <div>
            <button
              type="button"
              className="button"
              disabled={busy}
              aria-busy={busy}
              onClick={() => {
                void continueBatch();
              }}
            >
              <PlayIcon className="icon" />
              <span>Continue to {stageName(batch.stage)}</span>
            </button>
          </div>
        </div>
      ) : null}
      {batch.state === "failed" ? (
        <p className="summary summary-fail">
          <FailIcon className="icon" />
          <span>{batch.note ?? "The batch stopped. See the Bot log for the reason."}</span>
        </p>
      ) : null}
      {batch.state === "done" && batch.audit !== null ? <AuditFindings audit={batch.audit} /> : null}
      {batch.state === "done" && batch.audit !== null && !batch.audit.ok ? (
        <p className="field-hint">Hand to Claude opens once the blocking problems are fixed and the batch runs again.</p>
      ) : null}
      {batch.state === "done" && batch.audit?.ok === true ? <HandoffView key={batch.id} batchId={batch.id} /> : null}
    </div>
  );
}

export function BatchPanel(): ReactElement {
  const batch = useAppStore((s) => s.batch);
  const loaded = useAppStore((s) => s.batchLoaded);
  const error = useAppStore((s) => s.batchError);
  return (
    <section className="card batch-card" aria-labelledby="batch-title">
      <div className="card-head">
        <h2 id="batch-title">Batch</h2>
      </div>
      <div className="stack">
        <RunActions />
        {error !== null ? (
          <p className="summary summary-fail" role="alert">
            <FailIcon className="icon" />
            <span>{error}</span>
          </p>
        ) : null}
        {!loaded ? <p className="field-hint">Loading the latest batch...</p> : null}
        {loaded && batch === null ? (
          <div className="empty">
            <p>No batches yet.</p>
            <p className="field-hint">Drop videos in, then press Run everything.</p>
          </div>
        ) : null}
        {batch !== null ? <BatchDetails batch={batch} /> : null}
      </div>
    </section>
  );
}
