import { useCallback, useEffect, useState, type ReactElement } from "react";
import { BotLog } from "./components/BotLog";
import { EnginesModal } from "./components/EnginesModal";
import { TopBar } from "./components/TopBar";
import { browserEventSource, connectLogStream } from "./store/logStream";
import { appStore, useAppStore } from "./store/useAppStore";
import { applyTheme, saveTheme, type Theme } from "./theme";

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

export function App({ initialTheme }: { readonly initialTheme: Theme }): ReactElement {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  const changeTheme = useCallback((t: Theme) => {
    setTheme(t);
    applyTheme(t);
    saveTheme(t);
  }, []);

  useEffect(() => {
    void appStore.getState().loadAll();
    return connectLogStream(appStore, browserEventSource);
  }, []);

  return (
    <div className="page">
      <TopBar theme={theme} onThemeChange={changeTheme} />
      <main className="content">
        <BotsCard />
        <BotLog />
      </main>
      <ModalHost />
    </div>
  );
}
