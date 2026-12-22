import { PLATFORM_LABELS, type ClaudeHandoffPayload, type Visibility } from "@powsy/shared";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { ApiError, api as defaultApi, type Api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { CopyButton } from "../components/CopyButton";
import { CheckIcon, FailIcon, HandIcon, RefreshIcon } from "../icons";
import { messageOf, useAppStore } from "../store/useAppStore";

/** Matches what the prompt tells Claude to do (server/src/bots/posting.ts). */
const VISIBILITY_WORD: Readonly<Record<Visibility, string>> = {
  scheduled: "Claude schedules it with the platform's own scheduler",
  draft: "Claude saves it as a draft and does not publish it",
  public: "Claude fills it in, then waits for your OK before publishing",
};

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly payload: ClaudeHandoffPayload }
  /** 409: the server says there is nothing to hand over (for example, already handed). */
  | { readonly kind: "nothing"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

function captionText(caption: string, hashtags: readonly string[]): string {
  return hashtags.length > 0 ? `${caption}\n\n${hashtags.join(" ")}` : caption;
}

export function HandoffView({ batchId, api = defaultApi }: { readonly batchId: string; readonly api?: Api }): ReactElement {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [handed, setHanded] = useState<number | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);
  const refreshVideos = useAppStore((s) => s.refreshVideos);
  const result = useRef<HTMLParagraphElement>(null);

  // The button goes away once the posts are marked; move focus to the result so it never drops to the page.
  useEffect(() => {
    if (handed !== null) result.current?.focus({ preventScroll: true });
  }, [handed]);

  useEffect(() => {
    const ctrl = new AbortController();
    api.fetchHandoff(batchId, ctrl.signal).then(
      (payload) => {
        setLoad({ kind: "ready", payload });
      },
      (err: unknown) => {
        if (ctrl.signal.aborted) return;
        setLoad(err instanceof ApiError && err.status === 409 ? { kind: "nothing", message: err.message } : { kind: "error", message: messageOf(err) });
      },
    );
    return () => {
      ctrl.abort();
    };
  }, [api, batchId, attempt]);

  const markAsHanded = (): void => {
    setMarking(true);
    setMarkError(null);
    api.markHanded(batchId).then(
      (n) => {
        setHanded(n);
        setMarking(false);
        void refreshVideos();
      },
      (err: unknown) => {
        setMarkError(messageOf(err));
        setMarking(false);
      },
    );
  };

  return (
    <section className="stack" aria-labelledby="handoff-title">
      <h3 id="handoff-title" className="section-title handoff-title" tabIndex={-1}>
        Hand to Claude
      </h3>
      {load.kind === "loading" ? <p className="field-hint">Getting the posts ready...</p> : null}
      {load.kind === "nothing" ? (
        <div className="empty">
          <p>{load.message}</p>
          <p className="field-hint">Run new videos to get another set of posts.</p>
        </div>
      ) : null}
      {load.kind === "error" ? (
        <div className="stack">
          <p className="summary summary-fail" role="alert">
            <FailIcon className="icon" />
            <span>{load.message}</span>
          </p>
          <div>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => {
                setLoad({ kind: "loading" });
                setAttempt((n) => n + 1);
              }}
            >
              <RefreshIcon className="icon" />
              <span>Try again</span>
            </button>
          </div>
        </div>
      ) : null}
      {load.kind === "ready" ? (
        <>
          <p className="field-hint">
            Copy the prompt into Claude in Chrome. It uploads each post and schedules it for the time shown ({load.payload.timezone}). It stops and asks you before any sign-in, payment or new terms.
          </p>
          <div className="handoff-block">
            <div className="handoff-block-head">
              <h4 className="subsection-title">Prompt</h4>
              <CopyButton text={load.payload.promptText} label="Copy prompt" />
            </div>
            <pre className="handoff-prompt" tabIndex={0} aria-label="Prompt for Claude in Chrome">
              {load.payload.promptText}
            </pre>
          </div>
          <div className="handoff-block">
            <h4 className="subsection-title">
              {load.payload.posts.length} post{load.payload.posts.length === 1 ? "" : "s"}
            </h4>
            <ul className="handoff-posts">
              {load.payload.posts.map((p) => (
                <li key={`${p.platform}|${p.filePath}|${p.scheduleAtLocal}`} className="handoff-post">
                  <div className="handoff-block-head">
                    <p className="handoff-post-title">
                      {PLATFORM_LABELS[p.platform]}, {p.scheduleAtLocal}
                    </p>
                    <CopyButton text={captionText(p.caption, p.hashtags)} label="Copy caption" ariaLabel={`Copy ${PLATFORM_LABELS[p.platform]} caption for ${p.scheduleAtLocal}`} />
                  </div>
                  <p className="field-hint">{VISIBILITY_WORD[p.visibility]}{p.disclosure !== null ? `. Keep the disclosure ${p.disclosure}.` : "."}</p>
                  <p className="handoff-caption">{captionText(p.caption, p.hashtags)}</p>
                  <p className="handoff-file">{p.filePath}</p>
                </li>
              ))}
            </ul>
          </div>
          {load.payload.checklist.length > 0 ? (
            <div className="handoff-block">
              <h4 className="subsection-title">Check after the upload</h4>
              <ol className="handoff-checklist">
                {load.payload.checklist.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ol>
            </div>
          ) : null}
          {handed === null ? (
            <div className="stack">
              <p className="field-hint">After Claude has uploaded them, mark these posts as handed so they are not offered again.</p>
              <div>
                <ConfirmButton
                  label="Mark as handed"
                  confirmLabel={`Press again to mark ${String(load.payload.posts.length)} post${load.payload.posts.length === 1 ? "" : "s"}`}
                  className="button"
                  icon={<HandIcon className="icon" />}
                  busy={marking}
                  disabled={marking}
                  onConfirm={markAsHanded}
                />
              </div>
              {markError !== null ? (
                <p className="summary summary-fail" role="alert">
                  <FailIcon className="icon" />
                  <span>{markError}</span>
                </p>
              ) : null}
            </div>
          ) : (
            <p ref={result} className="summary summary-ok" role="status" tabIndex={-1}>
              <CheckIcon className="icon" />
              <span>
                Marked {handed} post{handed === 1 ? "" : "s"} as handed to Claude.
              </span>
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
