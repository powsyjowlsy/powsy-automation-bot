import type { CaptionPreviewRequest } from "@powsy/shared";
import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { ApiError, type Api } from "../../api";
import { FailIcon, PlayIcon, RefreshIcon } from "../../icons";
import { useReducedMotion } from "../../lib/reducedMotion";
import { messageOf } from "../../store/useAppStore";

export const PREVIEW_DELAY_MS = 400;
/** A moment when the second caption stands still, whatever the animation. */
export const STILL_SEC = 2.3;

/** How the last request ended. Stopped: the server dropped it for a newer one, e.g. from another tab. */
type Outcome = { readonly kind: "made" } | { readonly kind: "stopped" } | { readonly kind: "failed"; readonly message: string };

export function CaptionPreview({
  api,
  request,
  fontReady,
}: {
  readonly api: Api;
  /** Null while the output size is not valid. */
  readonly request: CaptionPreviewRequest | null;
  /** A font that arrives changes the picture, though the settings stay the same. */
  readonly fontReady: boolean;
}): ReactElement {
  const reduced = useReducedMotion();
  const video = useRef<HTMLVideoElement>(null);
  const [clip, setClip] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [done, setDone] = useState<{ readonly key: string; readonly outcome: Outcome } | null>(null);
  const body = request === null ? null : JSON.stringify(request);
  const key = `${String(body)} ${String(fontReady)} ${String(attempt)}`;

  useEffect(() => {
    if (body === null) return;
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      api.fetchCaptionPreview(JSON.parse(body) as CaptionPreviewRequest, ac.signal).then(
        (file) => {
          if (ac.signal.aborted) return;
          setClip(URL.createObjectURL(file));
          setDone({ key, outcome: { kind: "made" } });
        },
        (err: unknown) => {
          if (ac.signal.aborted) return;
          const stopped = err instanceof ApiError && err.status === 409;
          setDone({ key, outcome: stopped ? { kind: "stopped" } : { kind: "failed", message: messageOf(err) } });
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [api, body, key]);

  useEffect(
    () => () => {
      if (clip !== null) URL.revokeObjectURL(clip);
    },
    [clip],
  );

  const outcome = done?.key === key ? done.outcome : null;
  const working = body !== null && outcome === null;
  const status =
    body === null ? "Fix the output size to see a preview." : working ? (clip === null ? "Making the preview..." : "Updating the preview...") : outcome?.kind === "stopped" ? "The preview is out of date." : "";
  const shape = request === null ? undefined : ({ "--shape": String(request.resolution.width / request.resolution.height) } as CSSProperties);

  return (
    <div className="caption-preview" role="group" aria-label="Preview">
      <p className="field-label">Preview</p>
      <div className="caption-frame" style={shape} aria-busy={working}>
        {clip !== null && (
          <video
            ref={video}
            key={`${clip} ${String(reduced)}`}
            src={clip}
            muted
            playsInline
            autoPlay={!reduced}
            aria-label="Made-up clip with your captions"
            onLoadedMetadata={(e) => {
              if (reduced) e.currentTarget.currentTime = STILL_SEC;
            }}
          />
        )}
      </div>
      <p className="muted small caption-status" role="status">
        {status}
      </p>
      {outcome?.kind === "failed" && (
        <p className="field-error" role="alert">
          <FailIcon className="icon" />
          <span>{outcome.message}</span>
        </p>
      )}
      {outcome !== null && outcome.kind !== "made" ? (
        <button
          type="button"
          className="button button-quiet"
          onClick={() => {
            setAttempt((n) => n + 1);
          }}
        >
          <RefreshIcon className="icon" />
          <span>Try again</span>
        </button>
      ) : (
        <button
          type="button"
          className="button button-quiet"
          aria-disabled={clip === null}
          onClick={() => {
            const el = video.current;
            if (el === null) return;
            el.currentTime = 0;
            // A new preview can replace this one before it starts, which ends play() early.
            el.play().catch((err: unknown) => {
              console.warn("The preview did not play.", err);
            });
          }}
        >
          <PlayIcon className="icon" />
          <span>{reduced ? "Play" : "Play again"}</span>
        </button>
      )}
    </div>
  );
}
