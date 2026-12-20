import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { ApiError, fetchLog, fetchStatus, type Check, type LogEntry, type StatusReport } from "./api";
import { CheckIcon, FailIcon, MoonIcon, RefreshIcon, SunIcon, WarnIcon } from "./icons";
import { applyTheme, saveTheme, type Theme } from "./theme";

const TIME_ZONE = "Asia/Manila";
const LOG_LIMIT = 50;
const LOG_POLL_MS = 10_000;

const timeFormat = new Intl.DateTimeFormat("en-PH", {
  timeZone: TIME_ZONE,
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : timeFormat.format(d);
}

function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

const STATUS_TEXT: Record<Check["status"], string> = { ok: "OK", warn: "Warning", fail: "Needs fixing" };

function StatusIcon({ status }: { readonly status: Check["status"] }): ReactElement {
  if (status === "ok") return <CheckIcon className="icon icon-ok" />;
  if (status === "warn") return <WarnIcon className="icon icon-warn" />;
  return <FailIcon className="icon icon-fail" />;
}

function ThemeToggle({ theme, onChange }: { readonly theme: Theme; readonly onChange: (t: Theme) => void }): ReactElement {
  const next: Theme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => {
        onChange(next);
      }}
    >
      {theme === "dark" ? <SunIcon className="icon" /> : <MoonIcon className="icon" />}
    </button>
  );
}

function CheckList({ report }: { readonly report: StatusReport }): ReactElement {
  return (
    <ul className="check-list">
      {report.checks.map((c) => (
        <li key={c.id} className={`check check-${c.status}`}>
          <StatusIcon status={c.status} />
          <div className="check-body">
            <p className="check-label">
              {c.label}
              <span className="visually-hidden">: {STATUS_TEXT[c.status]}</span>
            </p>
            <p className="check-detail">{c.detail}</p>
            {c.fix !== null && <p className="check-fix">{c.fix}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function App({ initialTheme }: { readonly initialTheme: Theme }): ReactElement {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [status, setStatus] = useState<StatusReport | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [logError, setLogError] = useState<string | null>(null);
  const recheckAbort = useRef<AbortController | null>(null);

  const changeTheme = useCallback((t: Theme) => {
    setTheme(t);
    applyTheme(t);
    saveTheme(t);
  }, []);

  const loadLog = useCallback(
    (signal: AbortSignal): Promise<void> =>
      fetchLog(LOG_LIMIT, signal).then(
        (entries) => {
          setLog(entries);
          setLogError(null);
        },
        (err: unknown) => {
          if (!isAbort(err)) setLogError(errorText(err));
        },
      ),
    [],
  );

  useEffect(() => {
    const ac = new AbortController();
    fetchStatus(false, ac.signal)
      .then((r) => {
        setStatus(r);
        setStatusError(null);
      })
      .catch((err: unknown) => {
        if (!isAbort(err)) setStatusError(errorText(err));
      });
    void loadLog(ac.signal);
    const timer = window.setInterval(() => {
      void loadLog(ac.signal);
    }, LOG_POLL_MS);
    return () => {
      window.clearInterval(timer);
      ac.abort();
    };
  }, [loadLog]);

  useEffect(() => () => recheckAbort.current?.abort(), []);

  const recheck = useCallback(async () => {
    recheckAbort.current?.abort();
    const ac = new AbortController();
    recheckAbort.current = ac;
    setChecking(true);
    try {
      setStatus(await fetchStatus(true, ac.signal));
      setStatusError(null);
      await loadLog(ac.signal);
    } catch (err) {
      if (!isAbort(err)) setStatusError(errorText(err));
    } finally {
      if (recheckAbort.current === ac) {
        recheckAbort.current = null;
        setChecking(false);
      }
    }
  }, [loadLog]);

  return (
    <div className="page">
      <header className="topbar">
        <h1 className="wordmark">Powsy Automation Bot</h1>
        <ThemeToggle theme={theme} onChange={changeTheme} />
      </header>

      <main className="content">
        <section className="card" aria-labelledby="checks-title">
          <div className="card-head">
            <h2 id="checks-title">System check</h2>
            <button
              type="button"
              className="button"
              onClick={() => {
                void recheck();
              }}
              disabled={checking}
              aria-busy={checking}
            >
              <RefreshIcon className="icon" />
              {checking ? "Checking..." : "Check again"}
            </button>
          </div>

          {statusError !== null && (
            <p className="inline-error" role="alert">
              {statusError}
            </p>
          )}

          {status === null && statusError === null && <p className="muted">Running checks...</p>}

          {status !== null && (
            <>
              <p className={status.ready ? "summary summary-ok" : "summary summary-fail"} role="status">
                {status.ready
                  ? "Everything needed is in place. Claude jobs can run."
                  : "Fix the items marked below. Claude jobs stay off until they pass."}
              </p>
              <CheckList report={status} />
              <p className="muted small">Last checked {formatTime(status.checkedAt)} (Manila time)</p>
            </>
          )}
        </section>

        <section className="card" aria-labelledby="log-title">
          <div className="card-head">
            <h2 id="log-title">Bot log</h2>
          </div>
          {logError !== null && (
            <p className="inline-error" role="alert">
              {logError}
            </p>
          )}
          {log.length === 0 && logError === null ? (
            <p className="muted">No log entries yet.</p>
          ) : (
            <ol className="log" aria-live="polite">
              {log.map((e) => (
                <li key={e.id} className={`log-entry log-${e.level}`}>
                  <time dateTime={e.at} className="log-time">
                    {formatTime(e.at)}
                  </time>
                  <span className="log-bot">{e.bot}</span>
                  <span className="log-message">{e.message}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </main>
    </div>
  );
}
