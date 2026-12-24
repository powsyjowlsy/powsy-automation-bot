import { useCallback, useEffect, useState, type ReactElement } from "react";
import { BatchPanel } from "./batch/BatchPanel";
import { BotLog } from "./components/BotLog";
import { DropOverlay } from "./components/DropOverlay";
import { EnginesModal } from "./components/EnginesModal";
import { HoldBanner } from "./components/HoldBanner";
import { HowToUseModal } from "./components/HowToUseModal";
import { SetupGuideModal } from "./components/SetupGuideModal";
import { TopBar } from "./components/TopBar";
import { OfficeView } from "./office/OfficeView";
import { BotSettingsModal } from "./panels/BotSettingsModal";
import { connectConnections } from "./store/connectionSync";
import { browserEventSource, connectLogStream } from "./store/logStream";
import { connectTools } from "./store/toolSync";
import { appStore, useAppStore } from "./store/useAppStore";
import { applyTheme, saveTheme, type Theme } from "./theme";
import { VideoDetailModal } from "./videos/VideoDetailModal";
import { VideosCard } from "./videos/VideosCard";
import { CanvasView } from "./views/CanvasView";

function ModalHost(): ReactElement | null {
  const open = useAppStore((s) => s.openModal);
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  const closed = useCallback(() => {
    setOpenModal({ kind: "none" });
  }, [setOpenModal]);
  if (open.kind === "engines") return <EnginesModal onClosed={closed} />;
  if (open.kind === "help") return <HowToUseModal onClosed={closed} />;
  if (open.kind === "setup") return <SetupGuideModal onClosed={closed} />;
  if (open.kind === "bot") return <BotSettingsModal key={open.id} id={open.id} onClosed={closed} />;
  if (open.kind === "video") return <VideoDetailModal key={open.id} id={open.id} onClosed={closed} />;
  return null;
}

export function App({ initialTheme }: { readonly initialTheme: Theme }): ReactElement {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const view = useAppStore((s) => s.view);

  const changeTheme = useCallback((t: Theme) => {
    setTheme(t);
    applyTheme(t);
    saveTheme(t);
  }, []);

  useEffect(() => {
    void appStore.getState().loadAll();
    const stopSync = connectConnections(appStore);
    const stopTools = connectTools(appStore);
    const stopLog = connectLogStream(appStore, browserEventSource);
    return () => {
      stopSync();
      stopTools();
      stopLog();
    };
  }, []);

  return (
    <div className="page">
      <TopBar theme={theme} onThemeChange={changeTheme} />
      <main className="content">
        <HoldBanner />
        {view === "office" ? <OfficeView /> : <CanvasView />}
        <div className="work-grid">
          <VideosCard />
          <BatchPanel />
        </div>
        <BotLog />
      </main>
      <DropOverlay />
      <ModalHost />
    </div>
  );
}
