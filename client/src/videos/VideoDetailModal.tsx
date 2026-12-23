import { PLATFORM_LABELS } from "@powsy/shared";
import { useCallback, useEffect, useId, useRef, useState, type ReactElement, type SubmitEvent } from "react";
import { api as defaultApi, type Api, type VideoDetail } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { CopyButton } from "../components/CopyButton";
import { Modal, useModalClose } from "../components/Modal";
import { CheckIcon, FailIcon } from "../icons";
import { formatBytes, formatDuration, formatManila } from "../lib/format";
import { messageOf, useAppStore } from "../store/useAppStore";
import { EditedClip } from "./EditedClip";
import { POST_STATUS_WORD, TRANSCRIPT_SOURCE_WORD, VIDEO_STATUS_WORD, VISIBILITY_WORD } from "./labels";

export const MAX_NOTE_CHARS = 4000;
const count = new Intl.NumberFormat("en-PH");
const ESCAPE_WINDOW_MS = 4000;

function NoteForm({ detail, api, onDirtyChange }: { readonly detail: VideoDetail; readonly api: Api; readonly onDirtyChange: (dirty: boolean) => void }): ReactElement {
  const id = useId();
  const [saved, setSaved] = useState(detail.video.note ?? "");
  const [note, setNote] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const field = useRef<HTMLTextAreaElement>(null);
  const tooLong = note.length > MAX_NOTE_CHARS;
  const dirty = note !== saved;
  const refreshVideos = useAppStore((s) => s.refreshVideos);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const onSubmit = (e: SubmitEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (tooLong) {
      setError(`Notes can be up to ${count.format(MAX_NOTE_CHARS)} characters. Remove ${count.format(note.length - MAX_NOTE_CHARS)} to save.`);
      field.current?.focus();
      return;
    }
    setStatus("saving");
    setError(null);
    api.saveVideoNote(detail.video.id, note.trim() === "" ? null : note).then(
      (stored) => {
        const next = stored ?? "";
        setSaved(next);
        setNote(next);
        setStatus("saved");
        void refreshVideos();
      },
      (err: unknown) => {
        setStatus("idle");
        setError(messageOf(err));
        field.current?.focus();
      },
    );
  };

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      <div className="field">
        <label className="field-label" htmlFor={id}>
          Your note
        </label>
        <p id={`${id}-hint`} className="field-hint">
          Context for the captions: product names, who is in it, or subtitles you have.
        </p>
        <textarea
          id={id}
          ref={field}
          className="textarea"
          value={note}
          aria-invalid={tooLong || error !== null}
          aria-describedby={`${id}-hint ${id}-count${error !== null ? ` ${id}-error` : ""}`}
          onChange={(e) => {
            setNote(e.target.value);
            setError(null);
            setStatus("idle");
          }}
        />
        <p id={`${id}-count`} className={tooLong ? "field-error" : "field-hint"} aria-live="polite">
          {count.format(note.length)} of {count.format(MAX_NOTE_CHARS)} characters
        </p>
        {error !== null && (
          <p id={`${id}-error`} className="field-error" role="alert">
            <FailIcon className="icon" />
            <span>{error}</span>
          </p>
        )}
      </div>
      <div className="actions">
        <button type="submit" className="button" disabled={status === "saving" || !dirty} aria-busy={status === "saving"}>
          {status === "saving" ? "Saving..." : "Save note"}
        </button>
        {status === "saved" && !dirty && (
          <span className="upload-state" role="status">
            <CheckIcon className="icon icon-ok" />
            <span>Note saved</span>
          </span>
        )}
      </div>
    </form>
  );
}

function DetailBody({ detail, api, onDirtyChange, escapeArmed }: { readonly detail: VideoDetail; readonly api: Api; readonly onDirtyChange: (d: boolean) => void; readonly escapeArmed: boolean }): ReactElement {
  const close = useModalClose();
  const [dirty, setDirty] = useState(false);
  const track = useCallback(
    (d: boolean) => {
      setDirty(d);
      onDirtyChange(d);
    },
    [onDirtyChange],
  );
  const { video, transcript, captions, posts, edits } = detail;
  return (
    <>
      <div className="modal-body">
        <dl className="meta-grid">
          <div>
            <dt>Status</dt>
            <dd>{VIDEO_STATUS_WORD[video.status]}</dd>
          </div>
          <div>
            <dt>Length</dt>
            <dd>{formatDuration(video.durationMs)}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd>
              {formatBytes(video.sizeBytes)}
              {video.width !== null && video.height !== null && `, ${String(video.width)} by ${String(video.height)}`}
            </dd>
          </div>
          <div>
            <dt>Added</dt>
            <dd>{formatManila(video.createdAt)}</dd>
          </div>
        </dl>

        <EditedClip video={video} edits={edits} clipUrl={api.clipUrl} />

        <section className="detail-section" aria-labelledby="transcript-title">
          <h3 id="transcript-title">Transcript</h3>
          {transcript === null ? (
            <p className="muted">No transcript yet. The SEO Caption bot makes one when the video runs.</p>
          ) : (
            <>
              <p className="muted small">
                {TRANSCRIPT_SOURCE_WORD[transcript.source]} Language: {transcript.language}.
              </p>
              {transcript.text.trim() === "" ? <p className="muted">No spoken words.</p> : <p className="prose">{transcript.text}</p>}
              <h4>On screen</h4>
              <p className="prose">{transcript.onScreen ?? "Nothing recorded."}</p>
            </>
          )}
        </section>

        <section className="detail-section" aria-labelledby="captions-title">
          <h3 id="captions-title">Captions</h3>
          {captions.length === 0 ? (
            <p className="muted">No captions yet.</p>
          ) : (
            <ul className="caption-list">
              {captions.map((c) => {
                const full = [c.caption, c.hashtags.join(" ")].filter((x) => x.length > 0).join("\n\n");
                return (
                  <li key={c.platform} className="caption-item">
                    <div className="caption-head">
                      <h4>{PLATFORM_LABELS[c.platform]}</h4>
                      <CopyButton text={full} label="Copy" ariaLabel={`Copy ${PLATFORM_LABELS[c.platform]} caption`} />
                    </div>
                    <p className="prose">{c.caption}</p>
                    {c.hashtags.length > 0 && <p className="muted">{c.hashtags.join(" ")}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="detail-section" aria-labelledby="posts-title">
          <h3 id="posts-title">Posts</h3>
          {posts.length === 0 ? (
            <p className="muted">No posts planned yet. The Scheduler plans them when the video runs.</p>
          ) : (
            <ul className="post-list">
              {posts.map((p) => (
                <li key={p.id} className="post-item">
                  <span className="post-platform">{PLATFORM_LABELS[p.platform]}</span>
                  <span>{p.localLabel ?? (p.scheduledAtUtc !== null ? formatManila(p.scheduledAtUtc) : "No time yet")}</span>
                  <span className="muted">
                    {POST_STATUS_WORD[p.status]}
                    {p.visibility !== null && `, ${VISIBILITY_WORD[p.visibility]}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="detail-section" aria-labelledby="note-title">
          <h3 id="note-title">Note</h3>
          <NoteForm detail={detail} api={api} onDirtyChange={track} />
        </section>
      </div>
      <div className="modal-foot">
        <span className="muted small" role="status">
          {escapeArmed ? "Unsaved note. Press Escape or the close button again to close without saving." : ""}
        </span>
        <ConfirmButton label="Close" confirmLabel="Press again to close without saving" needsConfirm={dirty} className="button button-quiet" onConfirm={close} />
      </div>
    </>
  );
}

export function VideoDetailModal({ id, onClosed, api = defaultApi }: { readonly id: string; readonly onClosed: () => void; readonly api?: Api }): ReactElement {
  const [detail, setDetail] = useState<VideoDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [escapeArmed, setEscapeArmed] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<number | null>(null);
  const onDirtyChange = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    api.fetchVideo(id, ac.signal).then(setDetail, (err: unknown) => {
      if (!ac.signal.aborted) setError(messageOf(err));
    });
    return () => {
      ac.abort();
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [api, id]);

  const onRequestClose = (): boolean => {
    if (!dirty.current || escapeArmed) return true;
    setEscapeArmed(true);
    timer.current = window.setTimeout(() => {
      setEscapeArmed(false);
    }, ESCAPE_WINDOW_MS);
    return false;
  };

  return (
    <Modal title={detail?.video.originalName ?? "Video"} onClosed={onClosed} onRequestClose={onRequestClose} wide>
      {detail === null ? (
        <div className="modal-body">
          {error === null ? (
            <p className="muted">Loading video...</p>
          ) : (
            <p className="inline-error" role="alert">
              <FailIcon className="icon" />
              <span>{error}</span>
            </p>
          )}
        </div>
      ) : (
        <DetailBody detail={detail} api={api} onDirtyChange={onDirtyChange} escapeArmed={escapeArmed} />
      )}
    </Modal>
  );
}
