import type { Connection, ConnectionState, EngineId, QuotaRow, ToolId, ToolStatus } from "@powsy/shared";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import type { ConnectionAction } from "../api";
import { CheckIcon, FailIcon, IdleIcon, WarnIcon, WorkingIcon } from "../icons";
import { formatManila } from "../lib/format";
import { useKeepFocus } from "../lib/useKeepFocus";
import { browserStorage } from "../lib/viewPref";
import { useAppStore } from "../store/useAppStore";
import { InstallTool, useToolStatus } from "./InstallTool";

export const CLAUDE_USAGE_URL = "https://claude.ai/settings/usage";
const CONNECTED_KEY = "powsy.claudeConnected";
const SHOW_END_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;

const ACCOUNTS: Readonly<Record<EngineId, { name: string; tool: ToolId; signIn: string; warning: string }>> = {
  "claude-cli": {
    name: "Claude",
    tool: "claude-code",
    signIn: "Sign in to Claude Code",
    warning:
      "This signs Powsy out of Claude. Claude Code elsewhere on this computer stays signed in. If a batch is running, Powsy finishes the current step, then waits.",
  },
  "antigravity-cli": {
    name: "Gemini",
    tool: "antigravity",
    signIn: "Sign in to Antigravity",
    warning:
      "This also signs out the Antigravity app and its editor extensions on this computer. If a batch is running, Powsy finishes the current step, then waits.",
  },
};

const LABELS: Readonly<Record<ConnectionState, string>> = {
  checking: "Checking",
  "not-installed": "Not installed",
  "not-signed-in": "Not signed in",
  "signing-in": "Signing in. Finish in the window that opened.",
  "waiting-to-disconnect": "Waiting for the current step to finish",
  disconnecting: "Signing out",
  connected: "Connected",
  "wrong-account": "Connected the wrong way",
  unknown: "Couldn't check",
};

const INSTALL_LABELS: Readonly<Record<Exclude<ToolStatus["state"], "idle">, string>> = { installing: "Installing", checking: "Checking" };

/** The label says all there is to say in these states. */
const NO_DETAIL: ReadonlySet<ConnectionState> = new Set(["signing-in", "disconnecting"]);

function StateIcon({ state, toFix, working }: { readonly state: ConnectionState; readonly toFix: boolean; readonly working: boolean }): ReactElement {
  if (working) return <WorkingIcon className="icon" />;
  if (state === "connected") return toFix ? <WarnIcon className="icon icon-warn" /> : <CheckIcon className="icon icon-ok" />;
  if (state === "wrong-account") return <FailIcon className="icon icon-fail" />;
  if (state === "not-installed" || state === "not-signed-in") return <IdleIcon className="icon" />;
  if (state === "unknown") return <WarnIcon className="icon icon-warn" />;
  return <WorkingIcon className="icon" />;
}

function wasConnected(): boolean {
  try {
    return browserStorage()?.getItem(CONNECTED_KEY) === "1";
  } catch {
    // Unreadable storage only means the explanation is shown again.
    return false;
  }
}

function rememberConnected(): void {
  try {
    browserStorage()?.setItem(CONNECTED_KEY, "1");
  } catch {
    // Not fatal: the explanation is shown again next time.
  }
}

function QuotaList({ name, rows }: { readonly name: string; readonly rows: readonly QuotaRow[] }): ReactElement {
  return (
    <ul className="quota-list" aria-label={`${name} quota`}>
      {rows.map((row) => (
        <li key={`${row.name}/${row.window}`}>
          <div className="quota-head">
            <span className="quota-name">{row.window === "" ? row.name : `${row.name} (${row.window})`}</span>
            <span className="quota-left">{Math.round(row.remaining * 100)}% left</span>
          </div>
          <div className="progress" aria-hidden="true">
            <div className="progress-fill" style={{ transform: `scaleX(${String(row.remaining)})` }} />
          </div>
          {row.resetsAt !== null && <p className="muted small">Resets {formatManila(row.resetsAt)} (Manila time)</p>}
        </li>
      ))}
    </ul>
  );
}

type Warned = "disconnect" | "switch";

function Card({ connection }: { readonly connection: Connection }): ReactElement {
  const { engine, state, detail, fix, signInEndsAt, quota } = connection;
  const { name, tool, signIn, warning } = ACCOUNTS[engine];
  const pending = useAppStore((s) => s.connectionPending[engine]);
  const error = useAppStore((s) => s.connectionErrors[engine]);
  const refreshing = useAppStore((s) => s.connectionsRefreshing);
  const changeConnection = useAppStore((s) => s.changeConnection);
  const refreshConnections = useAppStore((s) => s.refreshConnections);
  const installState = useToolStatus(tool)?.state ?? "idle";
  const missing = state === "not-installed";
  const installing = missing && installState !== "idle";
  const label = installing ? INSTALL_LABELS[installState] : LABELS[state];

  const [warned, setWarned] = useState<Warned | null>(null);
  const signedIn = state === "connected" || state === "wrong-account";
  // The account changed under an open warning, for example in another tab.
  if (warned !== null && !signedIn) setWarned(null);
  const confirming = signedIn ? warned : null;

  const titleId = useId();
  const box = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<Warned | null>(null);
  const focus = useKeepFocus(box, heading, `${state}/${confirming ?? ""}/${installState}`);

  useLayoutEffect(() => {
    if (confirming !== null) safe.current?.focus();
    else if (returnTo.current !== null) {
      box.current?.querySelector<HTMLElement>(`[data-warns="${returnTo.current}"]`)?.focus();
      returnTo.current = null;
    }
  }, [confirming]);

  useEffect(() => {
    if (engine === "claude-cli" && state === "connected") rememberConnected();
  }, [engine, state]);

  const busy = pending !== undefined;
  const send = (action: ConnectionAction): void => {
    if (busy) return;
    void changeConnection(engine, action);
  };
  const button = (label: string, onClick: () => void, className = "button", warns?: Warned): ReactElement => (
    <button type="button" className={className} aria-disabled={busy} data-warns={warns} onClick={onClick}>
      {label}
    </button>
  );

  const endsSoon = signInEndsAt !== null && Date.parse(signInEndsAt) - Date.now() <= SHOW_END_WITHIN_MS;
  const noQuota = state === "connected" && engine === "claude-cli" && quota === null && !refreshing;

  return (
    <section ref={box} className="connection" aria-labelledby={titleId} {...focus}>
      <div className="connection-head">
        <h3 ref={heading} id={titleId} tabIndex={-1}>
          {name}
        </h3>
        <p className="connection-state">
          <StateIcon state={state} toFix={fix !== null} working={installing} />
          <span className="connection-label">{label}</span>
        </p>
      </div>
      <span className="visually-hidden" role="status">
        {`${name}: ${label}`}
      </span>

      {!NO_DETAIL.has(state) && !installing && <p className="muted connection-text">{detail}</p>}
      {missing ? <InstallTool tool={tool} otherwise={fix} /> : fix !== null && <p className="connection-text">{fix}</p>}
      {fix?.includes(CLAUDE_USAGE_URL) === true && !noQuota && (
        <p className="connection-text">
          <a className="connection-link" href={CLAUDE_USAGE_URL} target="_blank" rel="noreferrer">
            Open Claude&apos;s usage settings
          </a>
        </p>
      )}
      {engine === "claude-cli" && state === "not-signed-in" && !wasConnected() && (
        <p className="connection-text">
          Powsy now keeps its own Claude sign-in, so please sign in once here. Your normal Claude Code sign-in is not changed.
        </p>
      )}
      {endsSoon && <p className="connection-text">Your Claude sign-in ends on {formatManila(signInEndsAt)} (Manila time).</p>}

      {state === "connected" && quota !== null && quota.length > 0 && <QuotaList name={name} rows={quota} />}
      {noQuota && (
        <p className="connection-text">
          Claude doesn&apos;t report this here.{" "}
          <a className="connection-link" href={CLAUDE_USAGE_URL} target="_blank" rel="noreferrer">
            See your Claude usage
          </a>
        </p>
      )}

      {error !== undefined && (
        <p className="inline-error" role="alert">
          <FailIcon className="icon" />
          <span>{error}</span>
        </p>
      )}

      {missing ? null : confirming === null ? (
        <div className="actions">
          {state === "not-signed-in" &&
            button(signIn, () => {
              send("sign-in");
            })}
          {state === "signing-in" &&
            button(
              "Cancel",
              () => {
                send("cancel");
              },
              "button button-quiet",
            )}
          {state === "connected" &&
            button(
              "Disconnect",
              () => {
                setWarned("disconnect");
              },
              "button button-danger",
              "disconnect",
            )}
          {signedIn &&
            button(
              "Switch account",
              () => {
                setWarned("switch");
              },
              "button button-secondary",
              "switch",
            )}
          {state === "unknown" &&
            button("Check again", () => {
              void refreshConnections();
            })}
        </div>
      ) : (
        <div className="connection-warning" role="group" aria-label={`Before signing out of ${name}`}>
          <p className="connection-text" id={`${titleId}-warning`}>
            <WarnIcon className="icon icon-warn" />
            <span>{warning}</span>
          </p>
          <div className="actions">
            <button
              ref={safe}
              type="button"
              className="button button-quiet"
              aria-describedby={`${titleId}-warning`}
              onClick={() => {
                returnTo.current = confirming;
                setWarned(null);
              }}
            >
              Go back
            </button>
            {button(
              confirming === "disconnect" ? "Yes, disconnect" : "Yes, switch account",
              () => {
                setWarned(null);
                heading.current?.focus({ preventScroll: true });
                send(confirming);
              },
              "button button-danger",
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** One account: how it is connected, what is left of its plan, and what can be done. */
export function ConnectionCard({ engine }: { readonly engine: EngineId }): ReactElement | null {
  const connection = useAppStore((s) => s.connections?.connections.find((c) => c.engine === engine));
  return connection === undefined ? null : <Card connection={connection} />;
}
