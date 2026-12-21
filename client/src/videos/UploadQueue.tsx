import type { ReactElement } from "react";
import { CheckIcon, FailIcon, WorkingIcon } from "../icons";
import { useAppStore, type UploadRow } from "../store/useAppStore";

const percent = new Intl.NumberFormat("en-PH", { style: "percent", maximumFractionDigits: 0 });

function RowStatus({ row }: { readonly row: UploadRow }): ReactElement {
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  if (row.state === "failed") {
    return (
      <div className="upload-error" role="alert">
        <FailIcon className="icon icon-fail" />
        <span>
          {row.error ?? "The upload failed."}
          {row.videoId !== null && (
            <>
              {" "}
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  if (row.videoId !== null) setOpenModal({ kind: "video", id: row.videoId });
                }}
              >
                Open the existing video
              </button>
            </>
          )}
        </span>
      </div>
    );
  }
  if (row.state === "done") {
    return (
      <p className="upload-state">
        <CheckIcon className="icon icon-ok" />
        <span>Loaded</span>
      </p>
    );
  }
  if (row.state === "waiting") return <p className="upload-state muted">Waiting to upload</p>;
  return (
    <p className="upload-state">
      <WorkingIcon className="icon spin" />
      <span>Uploading {percent.format(row.progress)}</span>
    </p>
  );
}

export function UploadQueue(): ReactElement | null {
  const uploads = useAppStore((s) => s.uploads);
  const clearFinished = useAppStore((s) => s.clearFinishedUploads);
  if (uploads.length === 0) return null;
  const finished = uploads.some((u) => u.state === "done" || u.state === "failed");
  return (
    <div className="stack">
      <ol className="upload-list" aria-label="Uploads">
        {uploads.map((row) => (
          <li key={row.id} className="upload-row">
            <p className="upload-name">{row.fileName}</p>
            {(row.state === "uploading" || row.state === "done") && (
              <div
                className="progress"
                role="progressbar"
                aria-label={`Upload of ${row.fileName}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(row.progress * 100)}
              >
                <div className="progress-fill" style={{ transform: `scaleX(${String(row.progress)})` }} />
              </div>
            )}
            <RowStatus row={row} />
          </li>
        ))}
      </ol>
      {finished && (
        <div className="actions">
          <button type="button" className="button button-quiet" onClick={clearFinished}>
            Clear finished uploads
          </button>
        </div>
      )}
    </div>
  );
}
