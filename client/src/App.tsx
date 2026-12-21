import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { BOT_REGISTRY, ENGINE_LABELS, ENGINE_IDS, type LogSource } from "@powsy/shared";
import {
  ApiError,
  fetchBots,
  fetchEngines,
  fetchLog,
  type BotSummary,
  type EngineCheck,
  type EngineCheckMode,
  type EngineReport,
  type LogEntry,
} from "./api";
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

const STATUS_TEXT: Record<EngineCheck["status"], string> = { ok: "OK", warn: "Warning", fail: "Needs fixing" };

function StatusIcon({ status }: { readonly status: EngineCheck["status"] }): ReactElement {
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

function botName(source: LogSource): string {
  return source === "system" ? "System" : BOT_REGISTRY[source].name;
}

function EngineBadges({ report }: { readonly report: EngineReport }): ReactElement {
  const items = [
    ...ENGINE_IDS.map((id) => ({ key: id, label: ENGINE_LABELS[id], on: report.engines[id] })),
    { key: "whisper", label: "Transcription (local Whisper)", on: report.transcription },
  ];
  return (
    <ul className="badges" aria-label="Engines">
      {items.map((i) => (
        <li key={i.key} className={i.on ? "badge badge-on" : "badge badge-off"}>
          {i.on ? <CheckIcon className="icon" /> : <WarnIcon className="icon" />}
          <span>
            {i.label}: {i.on ? "ready" : "off"}
          </span>
        </li>
      ))}
    </ul>
  );
}

function BotList({ bots }: { readonly bots: readonly BotSummary[] }): ReactElement {
  return (
    <ul className="bot-list">
      {bots.map((b) => (
        <li key={b.id} className="bot">
          <p className="bot-name">
            {b.name}
            {b.usesEngine && <span className="tag">Uses AI</span>}
          </p>
          <p className="check-detail">{b.summary}</p>
          <p className="small muted">
            {b.savedWasInvalid
              ? "Saved settings no longer fit this version, so defaults are in use until you save again."
              : b.source === "saved"
                ? "Using your saved settings."
                : "Using default settings."}
          </p>
        </li>
      ))}
    </ul>
  );
}

function CheckList({ report }: { readonly report: EngineReport }): ReactElement {
  return (
    <ul className="check-list">
      {report.checks.map((c) => (
        <li key={c.id} className={`check check-${c.status}`}>
          <StatusIcon status={c.status} />
          <div className="check-body">
            <p className="check-label">
              {c.label}
              {!c.required && <span className="tag">Optional</span>}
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
  const [status, setStatus] = useState<EngineReport | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [checking, setChecking] = useState<EngineCheckMode | null>(null);
  const [bots, setBots] = useState<BotSummary[] | null>(null);
  const [botsError, setBotsError] = useState<string | null>(null);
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
    fetchEngines("cached", ac.signal)
      .then((r) => {
        setStatus(r);
        setStatusError(null);
      })
      .catch((err: unknown) => {
        if (!isAbort(err)) setStatusError(errorText(err));
      });
    fetchBots(ac.signal)
      .then((b) => {
        setBots(b);
        setBotsError(null);
      })
      .catch((err: unknown) => {
        if (!isAbort(err)) setBotsError(errorText(err));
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

  const recheck = useCallback(async (mode: "refresh" | "deep") => {
    recheckAbort.current?.abort();
    const ac = new AbortController();
    recheckAbort.current = ac;
    setChecking(mode);
    try {
      setStatus(await fetchEngines(mode, ac.signal));
      setStatusError(null);
      await loadLog(ac.signal);
    } catch (err) {
      if (!isAbort(err)) setStatusError(errorText(err));
    } finally {
      if (recheckAbort.current === ac) {
        recheckAbort.current = null;
        setChecking(null);
      }
    }
  }, [loadLog]);

  return (
    <div className="page">
      <header className="topbar">
        <h1 className="wordmark">
          Powsy Automation Bot <span className="tagline">24/7</span>
        </h1>
        <ThemeToggle theme={theme} onChange={changeTheme} />
      </header>

      <main className="content">
        <section className="card" aria-labelledby="checks-title">
          <div className="card-head">
            <h2 id="checks-title">AI Engines</h2>
            <div className="actions">
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  void recheck("deep");
                }}
                disabled={checking !== null}
                aria-busy={checking === "deep"}
                title="Sends Antigravity CLI one short prompt. Uses a little of your Google AI Pro quota."
              >
                {checking === "deep" ? "Testing Gemini..." : "Test Gemini"}
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  void recheck("refresh");
                }}
                disabled={checking !== null}
                aria-busy={checking === "refresh"}
              >
                <RefreshIcon className="icon" />
                {checking === "refresh" ? "Checking..." : "Check again"}
              </button>
            </div>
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
                  ? "Everything required is in place. Bots can run."
                  : "Fix the items marked below. Bots stay off until the required ones pass."}
              </p>
              <EngineBadges report={status} />
              <CheckList report={status} />
              <p className="muted small">Last checked {formatTime(status.checkedAt)} (Manila time)</p>
            </>
          )}
        </section>

        <section className="card" aria-labelledby="bots-title">
          <div className="card-head">
            <h2 id="bots-title">Bots</h2>
          </div>
          {botsError !== null && (
            <p className="inline-error" role="alert">
              {botsError}
            </p>
          )}
          {bots === null && botsError === null && <p className="muted">Loading bots...</p>}
          {bots !== null && <BotList bots={bots} />}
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
                  <span className="log-bot">{botName(e.bot)}</span>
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
