import type { VideoEdit } from "@powsy/shared";
import { useState, type ReactElement } from "react";
import { FailIcon } from "../icons";
import { formatBytes, formatDuration } from "../lib/format";
import { editStateWord } from "./labels";

type ClipUrl = (videoId: string, editId: string) => string;

/**
 * The edit to show: the newest one. When a re-edit failed, the earlier clip of the
 * same batch is the one that gets posted, so that one is shown.
 */
function shownEdit(edits: readonly VideoEdit[]): VideoEdit | undefined {
  const newest = edits[0];
  if (newest === undefined || newest.mode === "original" || newest.state !== "failed" || newest.hasClip) return newest;
  return edits.find((e) => e.hasClip && e.batchId === newest.batchId) ?? newest;
}

/** "Attempt 1: Sent back for another edit. Cuts are choppy." */
function attemptLine(edit: VideoEdit): string {
  const why = edit.error ?? edit.review?.problems[0]?.message;
  return `Attempt ${String(edit.attempt)}: ${editStateWord(edit)}.${why === undefined ? "" : ` ${why}`}`;
}

function Player({ src, name, edit }: { readonly src: string; readonly name: string; readonly edit: VideoEdit }): ReactElement {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <p className="inline-error" role="alert">
        <FailIcon className="icon" />
        <span>This browser can&apos;t play the clip.</span>
      </p>
    );
  }
  return (
    <video
      className="clip-player"
      src={src}
      width={edit.width ?? undefined}
      height={edit.height ?? undefined}
      controls
      preload="metadata"
      playsInline
      aria-label={`Edited clip of ${name}`}
      onError={() => {
        setBroken(true);
      }}
    />
  );
}

function Facts({ edit }: { readonly edit: VideoEdit }): ReactElement {
  return (
    <dl className="meta-grid">
      <div>
        <dt>Length</dt>
        <dd>
          {formatDuration(edit.sourceDurationMs)} to {formatDuration(edit.durationMs)}
        </dd>
      </div>
      <div>
        <dt>Cuts</dt>
        <dd>
          {edit.cutCount} ({(edit.cutMs / 1000).toFixed(1)} s)
        </dd>
      </div>
      <div>
        <dt>Size</dt>
        <dd>
          {edit.sizeBytes === null ? "Unknown size" : formatBytes(edit.sizeBytes)}
          {edit.width !== null && edit.height !== null && `, ${String(edit.width)} by ${String(edit.height)}`}
        </dd>
      </div>
      <div>
        <dt>Captions</dt>
        <dd>{edit.captionsBurned ? "On the video" : "None"}</dd>
      </div>
    </dl>
  );
}

function Current({ edit, videoId, name, clipUrl }: { readonly edit: VideoEdit; readonly videoId: string; readonly name: string; readonly clipUrl: ClipUrl }): ReactElement {
  const remarks = [...(edit.error === null ? [] : [edit.error]), ...(edit.review?.problems.map((p) => p.message) ?? []), ...edit.notes];
  return (
    <>
      <p className={`edit-state edit-state-${edit.state}`}>{editStateWord(edit)}</p>
      {edit.mode === "original" && <p className="muted">Editing is off, so the original video is used.</p>}
      {edit.hasClip && (
        <>
          <Player key={edit.id} src={clipUrl(videoId, edit.id)} name={name} edit={edit} />
          <Facts edit={edit} />
        </>
      )}
      {remarks.length > 0 && (
        <ul className="edit-remarks">
          {remarks.map((text, i) => (
            <li key={`${String(i)} ${text}`}>{text}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The video detail's part about the Video Editor: the clip, what changed, the review and earlier attempts. */
export function EditedClip({ video, edits, clipUrl }: { readonly video: { readonly id: string; readonly originalName: string }; readonly edits: readonly VideoEdit[]; readonly clipUrl: ClipUrl }): ReactElement {
  const shown = shownEdit(edits);
  const others = edits.filter((e) => e !== shown);
  return (
    <section className="detail-section" aria-labelledby="clip-title">
      <h3 id="clip-title">Edited clip</h3>
      {shown === undefined ? (
        <p className="muted">Not edited yet. The Video Editor makes a clip when the video runs.</p>
      ) : (
        <Current edit={shown} videoId={video.id} name={video.originalName} clipUrl={clipUrl} />
      )}
      {others.length > 0 && (
        <>
          <h4>Earlier attempts</h4>
          <ul className="edit-remarks">
            {others.map((e) => (
              <li key={e.id}>{attemptLine(e)}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
