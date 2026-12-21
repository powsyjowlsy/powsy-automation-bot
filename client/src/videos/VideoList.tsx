import type { ReactElement } from "react";
import { FilmIcon } from "../icons";
import { formatDuration, formatManila } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { VIDEO_STATUS_WORD } from "./labels";

export function VideoList(): ReactElement {
  const videos = useAppStore((s) => s.videos);
  const loaded = useAppStore((s) => s.videosLoaded);
  const error = useAppStore((s) => s.videosError);
  const selected = useAppStore((s) => s.selectedVideoIds);
  const toggle = useAppStore((s) => s.toggleVideoSelected);
  const setOpenModal = useAppStore((s) => s.setOpenModal);

  if (!loaded) return <p className="muted">Loading videos...</p>;

  return (
    <div className="stack">
      {error !== null && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {videos.length === 0 && error === null ? (
        <div className="empty">
          <p>No videos yet.</p>
          <p className="muted">Drop videos above, or choose them from your computer. They wait here until you press Run everything.</p>
        </div>
      ) : (
        <ul className="video-list" aria-label="Videos">
          {videos.map((v) => (
            <li key={v.id} className="video-row">
              <label className="video-select">
                <input
                  type="checkbox"
                  checked={selected.includes(v.id)}
                  onChange={() => {
                    toggle(v.id);
                  }}
                />
                <span className="visually-hidden">Select {v.originalName}</span>
              </label>
              <button
                type="button"
                className="video-open"
                aria-haspopup="dialog"
                onClick={() => {
                  setOpenModal({ kind: "video", id: v.id });
                }}
              >
                <FilmIcon className="icon" />
                <span className="video-name">{v.originalName}</span>
              </button>
              <span className={`video-status video-status-${v.status}`}>{VIDEO_STATUS_WORD[v.status]}</span>
              <span className="video-meta">
                {formatDuration(v.durationMs)}, added {formatManila(v.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
