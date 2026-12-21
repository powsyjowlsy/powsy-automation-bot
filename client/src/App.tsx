import { BOT_REGISTRY, type LogSource } from "@powsy/shared";
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { fetchLog, type LogEntry } from "./api";
import { EnginesModal } from "./components/EnginesModal";
import { TopBar } from "./components/TopBar";
import { formatClock } from "./lib/format";
import { appStore, messageOf, useAppStore } from "./store/useAppStore";
import { applyTheme, saveTheme, type Theme } from "./theme";

const LOG_LIMIT = 50;
const LOG_POLL_MS = 10_000;

function botName(source: LogSource): string {
  return source === "system" ? "System" : BOT_REGISTRY[source].name;
}

function ModalHost(): ReactElement | null {
  const open = useAppStore((s) => s.openModal);
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  const closed = useCallback(() => {
    setOpenModal({ kind: "none" });
  }, [setOpenModal]);
  if (open.kind === "engines") return <EnginesModal onClosed={closed} />;
  return null;
}

function BotsCard(): ReactElement {
  const bots = useAppStore((s) => s.bots);
  const error = useAppStore((s) => s.botsError);
  return (
    <section className="card" aria-labelledby="bots-title">
      <div className="card-head">
        <h2 id="bots-title">Bots</h2>
      </div>
      {error !== null && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <ul className="check-list">
        {bots.map((b) => (
          <li key={b.id} className="check">
            <div className="check-body">
              <p className="check-label">{b.name}</p>
              <p className="check-detail">{b.summary}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PollingLog(): ReactElement {
  const [log, setLog] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    const load = (): void => {
      fetchLog(LOG_LIMIT, ac.signal).then(
        (entries) => {
          setLog(entries);
          setError(null);
        },
        (err: unknown) => {
          if (!ac.signal.aborted) setError(messageOf(err));
        },
      );
    };
    load();
    const timer = window.setInterval(load, LOG_POLL_MS);
    return () => {
      window.clearInterval(timer);
      ac.abort();
    };
  }, []);
  return (
    <section className="card" aria-labelledby="log-title">
      <div className="card-head">
        <h2 id="log-title">Bot log</h2>
      </div>
      {error !== null && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <ol className="log">
        {log.map((e) => (
          <li key={e.id} className={`log-entry log-${e.level}`}>
            <time dateTime={e.at} className="log-time">
              {formatClock(e.at)}
            </time>
            <span className="log-bot">{botName(e.bot)}</span>
            <span className="log-message">{e.message}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function App({ initialTheme }: { readonly initialTheme: Theme }): ReactElement {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  const changeTheme = useCallback((t: Theme) => {
    setTheme(t);
    applyTheme(t);
    saveTheme(t);
  }, []);

  useEffect(() => {
    void appStore.getState().loadAll();
  }, []);

  return (
    <div className="page">
      <TopBar theme={theme} onThemeChange={changeTheme} />
      <main className="content">
        <BotsCard />
        <PollingLog />
      </main>
      <ModalHost />
    </div>
  );
}
