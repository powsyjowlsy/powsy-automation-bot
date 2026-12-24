import type { AppSettings, Batch, BotId, ConnectionsReport, EngineId, EngineReport, PipelineEvent, ToolId, ToolsReport } from "@powsy/shared";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { ApiError, api as defaultApi, type Api, type BotSummary, type ConnectionAction, type EngineCheckMode, type StoredVideo } from "../api";
import { mergeEvents } from "../lib/logBuffer";
import { checkExtension } from "../lib/uploadErrors";
import { browserStorage, loadView, saveView, type ViewName } from "../lib/viewPref";

export type OpenModal =
  | { readonly kind: "none" }
  | { readonly kind: "engines" }
  | { readonly kind: "bot"; readonly id: BotId }
  | { readonly kind: "video"; readonly id: string }
  | { readonly kind: "help" }
  | { readonly kind: "setup" };

export type LogStatus = "connecting" | "live" | "reconnecting";

export interface UploadRow {
  readonly id: string;
  readonly fileName: string;
  /** 0 to 1. */
  readonly progress: number;
  readonly state: "waiting" | "uploading" | "done" | "failed";
  readonly error: string | null;
  /** The new video, or the existing one on a duplicate. */
  readonly videoId: string | null;
}

export interface AppState {
  readonly engines: EngineReport | null;
  readonly enginesError: string | null;
  /** Which engine check is running, if any. */
  readonly enginesBusy: EngineCheckMode | null;
  readonly appSettings: AppSettings | null;
  readonly appSettingsError: string | null;
  readonly appSettingsBusy: boolean;
  /** 7 entries in BOT_IDS order once loaded. */
  readonly bots: readonly BotSummary[];
  readonly botsError: string | null;
  /** The Loader's accepted formats, for the check before upload. Null until loaded. */
  readonly acceptedFormats: readonly string[] | null;
  readonly videos: readonly StoredVideo[];
  readonly videosLoaded: boolean;
  readonly videosError: string | null;
  readonly selectedVideoIds: readonly string[];
  /** The latest batch. */
  readonly batch: Batch | null;
  readonly batchLoaded: boolean;
  /** Inline message for the batch panel: a refusal or a failed refresh. */
  readonly batchError: string | null;
  readonly batchBusy: boolean;
  readonly log: readonly PipelineEvent[];
  readonly logStatus: LogStatus;
  readonly uploads: readonly UploadRow[];
  readonly openModal: OpenModal;

  /** The two accounts and the pause, as the server last told them. */
  readonly connections: ConnectionsReport | null;
  readonly connectionsError: string | null;
  readonly connectionsRefreshing: boolean;
  /** The request that is under way for an account. */
  readonly connectionPending: Partial<Record<EngineId, ConnectionAction>>;
  /** Why the last request for an account was refused. */
  readonly connectionErrors: Partial<Record<EngineId, string>>;
  readonly holdPending: boolean;
  readonly holdError: string | null;
  /** What can be installed, and the install that is going on. */
  readonly tools: ToolsReport | null;
  /** The tool whose install was just asked for. */
  readonly toolPending: ToolId | null;
  /** Why the last request to install was refused. */
  readonly toolErrors: Partial<Record<ToolId, string>>;

  readonly loadConnections: () => Promise<void>;
  readonly refreshConnections: () => Promise<void>;
  readonly changeConnection: (engine: EngineId, action: ConnectionAction) => Promise<void>;
  readonly releaseHold: () => Promise<void>;
  readonly loadTools: () => Promise<void>;
  readonly installTool: (tool: ToolId) => Promise<void>;
  readonly loadAll: () => Promise<void>;
  readonly checkEngines: (mode: EngineCheckMode) => Promise<void>;
  readonly setAffiliateMode: (on: boolean) => Promise<void>;
  readonly refreshBots: () => Promise<void>;
  readonly refreshLoaderFormats: () => Promise<void>;
  /** Which main view is showing. Saved between visits. */
  readonly view: ViewName;
  /** True while files are being dragged over the window. */
  readonly dragActive: boolean;
  readonly setView: (view: ViewName) => void;
  readonly setDragActive: (on: boolean) => void;
  readonly refreshVideos: () => Promise<void>;
  readonly refreshBatch: () => Promise<void>;
  /** Run everything (no ids) or Run selected. */
  readonly runBatch: (videoIds?: readonly string[]) => Promise<void>;
  readonly continueBatch: () => Promise<void>;
  /** Puts a batch the panel already fetched (for example after Mark as handed) into the store. */
  readonly setBatch: (batch: Batch) => void;
  readonly addLogEvents: (events: readonly PipelineEvent[]) => void;
  readonly setLogStatus: (status: LogStatus) => void;
  readonly enqueueUploads: (files: readonly File[]) => void;
  readonly clearFinishedUploads: () => void;
  readonly toggleVideoSelected: (id: string) => void;
  readonly clearSelection: () => void;
  readonly setOpenModal: (modal: OpenModal) => void;
}

export function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}

export function createAppStore(api: Api): StoreApi<AppState> {
  const files = new Map<string, File>();
  let uploadSeq = 0;
  let pumping = false;
  /** Answers to button presses so far. A read sent before the latest one is out of date. */
  let answered = 0;
  let presses = 0;
  /** The same for the install buttons. */
  let toolAnswers = 0;
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  let pressesAtRefresh = 0;
  /** What the last failed read of the batch said. It shares its place with the reason why a start was refused. */
  let batchReadError: string | null = null;

  return createStore<AppState>()((set, get) => {
    function patchUpload(id: string, patch: Partial<UploadRow>): void {
      set((s) => ({ uploads: s.uploads.map((u) => (u.id === id ? { ...u, ...patch } : u)) }));
    }

    async function pump(): Promise<void> {
      if (pumping) return;
      pumping = true;
      try {
        for (;;) {
          const next = get().uploads.find((u) => u.state === "waiting");
          if (next === undefined) break;
          const file = files.get(next.id);
          if (file === undefined) {
            patchUpload(next.id, { state: "failed", error: "The file is no longer available. Drop it again." });
            continue;
          }
          patchUpload(next.id, { state: "uploading", progress: 0 });
          try {
            const video = await api.uploadVideo(file, (p) => {
              patchUpload(next.id, { progress: p });
            });
            patchUpload(next.id, { state: "done", progress: 1, videoId: video.id });
            await get().refreshVideos();
          } catch (err) {
            patchUpload(next.id, {
              state: "failed",
              error: messageOf(err),
              videoId: err instanceof ApiError ? (err.videoId ?? null) : null,
            });
          } finally {
            files.delete(next.id);
          }
        }
      } finally {
        pumping = false;
      }
    }

    /** Shows a new report. Why a button was refused is no longer true once an account's state changes. */
    function showReport(connections: ConnectionsReport): void {
      const before = get().connections;
      const changed = connections.connections.some((c) => before?.connections.some((b) => b.engine === c.engine && b.state !== c.state) === true);
      set({ connections, connectionsError: null, ...(changed ? { connectionErrors: {}, holdError: null } : {}) });
    }

    function applyAnswer(connections: ConnectionsReport): void {
      answered += 1;
      showReport(connections);
    }

    async function refreshNow(): Promise<void> {
      for (let again = true; again; again = takeRefreshAgain()) {
        pressesAtRefresh = presses;
        try {
          applyAnswer(await api.refreshConnections());
          // The refresh checked the engines too. Read the result without showing "Checking".
          set({ engines: await api.fetchEngines("cached"), enginesError: null });
        } catch (err) {
          set({ connectionsError: messageOf(err) });
        }
      }
    }

    function takeRefreshAgain(): boolean {
      const again = refreshAgain;
      refreshAgain = false;
      return again;
    }

    return {
      connections: null,
      connectionsError: null,
      connectionsRefreshing: false,
      connectionPending: {},
      connectionErrors: {},
      holdPending: false,
      holdError: null,

      loadConnections: async () => {
        const before = answered;
        try {
          const connections = await api.fetchConnections();
          if (answered === before) showReport(connections);
        } catch (err) {
          set({ connectionsError: messageOf(err) });
        }
      },

      refreshConnections: () => {
        if (refreshing !== null) {
          // A button was pressed since the running refresh began, so its answer may be too old.
          if (presses !== pressesAtRefresh) refreshAgain = true;
          return refreshing;
        }
        set({ connectionsRefreshing: true });
        refreshing = refreshNow().finally(() => {
          refreshing = null;
          set({ connectionsRefreshing: false });
        });
        return refreshing;
      },

      changeConnection: async (engine, action) => {
        presses += 1;
        set((s) => ({ connectionPending: { ...s.connectionPending, [engine]: action }, connectionErrors: { ...s.connectionErrors, [engine]: undefined } }));
        try {
          applyAnswer(await api.changeConnection(engine, action));
        } catch (err) {
          // Refused often means another tab got there first: show what is true now, then why.
          await get().loadConnections();
          set((s) => ({ connectionErrors: { ...s.connectionErrors, [engine]: messageOf(err) } }));
        } finally {
          set((s) => ({ connectionPending: { ...s.connectionPending, [engine]: undefined } }));
        }
      },

      releaseHold: async () => {
        set({ holdPending: true, holdError: null });
        try {
          applyAnswer(await api.releaseHold());
          set({ batchError: null });
          await get().refreshBatch();
        } catch (err) {
          await get().loadConnections();
          set({ holdError: messageOf(err) });
        } finally {
          set({ holdPending: false });
        }
      },

      tools: null,
      toolPending: null,
      toolErrors: {},

      loadTools: async () => {
        const before = toolAnswers;
        try {
          const tools = await api.fetchTools();
          if (toolAnswers === before) set({ tools });
        } catch {
          // What is shown stays. Without a first answer there is the official page instead of a button.
        }
      },

      installTool: async (tool) => {
        set({ toolPending: tool, toolErrors: {} });
        try {
          const tools = await api.installTool(tool);
          toolAnswers += 1;
          set({ tools });
        } catch (err) {
          // Refused often means another tab got there first: show what is true now, then why.
          await Promise.all([get().loadTools(), get().loadConnections(), get().checkEngines("cached")]);
          set({ toolErrors: { [tool]: messageOf(err) } });
        } finally {
          set({ toolPending: null });
        }
      },

      engines: null,
      enginesError: null,
      enginesBusy: null,
      appSettings: null,
      appSettingsError: null,
      appSettingsBusy: false,
      bots: [],
      botsError: null,
      acceptedFormats: null,
      videos: [],
      videosLoaded: false,
      videosError: null,
      selectedVideoIds: [],
      batch: null,
      batchLoaded: false,
      batchError: null,
      batchBusy: false,
      log: [],
      logStatus: "connecting",
      uploads: [],
      openModal: { kind: "none" },
      view: loadView(browserStorage()),
      dragActive: false,

      loadAll: async () => {
        const s = get();
        await Promise.all([
          s.checkEngines("cached"),
          s.refreshBots(),
          s.refreshLoaderFormats(),
          s.refreshVideos(),
          s.refreshBatch(),
          api.fetchAppSettings().then(
            (appSettings) => {
              set({ appSettings, appSettingsError: null });
            },
            (err: unknown) => {
              set({ appSettingsError: messageOf(err) });
            },
          ),
        ]);
      },

      checkEngines: async (mode) => {
        set({ enginesBusy: mode, enginesError: null });
        try {
          set({ engines: await api.fetchEngines(mode) });
        } catch (err) {
          set({ enginesError: messageOf(err) });
        } finally {
          set({ enginesBusy: null });
        }
      },

      setAffiliateMode: async (on) => {
        set({ appSettingsBusy: true, appSettingsError: null });
        try {
          // Show what the server saved, not what was asked for.
          set({ appSettings: await api.saveAppSettings({ affiliateMode: on }) });
        } catch (err) {
          set({ appSettingsError: messageOf(err) });
        } finally {
          set({ appSettingsBusy: false });
        }
      },

      refreshBots: async () => {
        try {
          set({ bots: await api.fetchBots(), botsError: null });
        } catch (err) {
          set({ botsError: messageOf(err) });
        }
      },

      refreshLoaderFormats: async () => {
        try {
          set({ acceptedFormats: (await api.fetchBotSettings("loader")).params.acceptedFormats });
        } catch {
          // Leave the check to the server, which refuses wrong formats with the same words.
          set({ acceptedFormats: null });
        }
      },

      refreshVideos: async () => {
        try {
          const videos = await api.fetchVideos();
          const ids = new Set(videos.map((v) => v.id));
          set((s) => ({ videos, videosLoaded: true, videosError: null, selectedVideoIds: s.selectedVideoIds.filter((id) => ids.has(id)) }));
        } catch (err) {
          set({ videosError: messageOf(err), videosLoaded: true });
        }
      },

      refreshBatch: async () => {
        try {
          const [latest] = await api.fetchBatches();
          set((s) => ({ batch: latest ?? null, batchLoaded: true, batchError: s.batchError === batchReadError ? null : s.batchError }));
          batchReadError = null;
        } catch (err) {
          batchReadError = messageOf(err);
          set({ batchError: batchReadError, batchLoaded: true });
        }
      },

      runBatch: async (videoIds) => {
        set({ batchBusy: true, batchError: null });
        try {
          const batch = await api.startBatch(videoIds);
          set({ batch, selectedVideoIds: [] });
          await get().refreshVideos();
        } catch (err) {
          set({ batchError: messageOf(err) });
          // A refused start can mean that work was paused, or that the check before it found something.
          await Promise.all([get().loadConnections(), get().checkEngines("cached")]);
        } finally {
          set({ batchBusy: false });
        }
      },

      continueBatch: async () => {
        const current = get().batch;
        if (current === null) return;
        set({ batchBusy: true, batchError: null });
        try {
          set({ batch: await api.continueBatch(current.id) });
        } catch (err) {
          set({ batchError: messageOf(err) });
        } finally {
          set({ batchBusy: false });
        }
      },

      setBatch: (batch) => {
        set({ batch });
      },

      addLogEvents: (events) => {
        const merged = mergeEvents(get().log, events);
        if (merged !== get().log) set({ log: merged });
      },

      setLogStatus: (logStatus) => {
        if (get().logStatus !== logStatus) set({ logStatus });
      },

      enqueueUploads: (picked) => {
        const formats = get().acceptedFormats;
        const rows: UploadRow[] = [];
        for (const file of picked) {
          uploadSeq += 1;
          const id = `u${String(uploadSeq)}`;
          const refused = formats === null ? null : checkExtension(file.name, formats);
          if (refused === null) files.set(id, file);
          rows.push({
            id,
            fileName: file.name,
            progress: 0,
            state: refused === null ? "waiting" : "failed",
            error: refused,
            videoId: null,
          });
        }
        set((s) => ({ uploads: [...s.uploads, ...rows] }));
        void pump();
      },

      clearFinishedUploads: () => {
        set((s) => ({ uploads: s.uploads.filter((u) => u.state === "waiting" || u.state === "uploading") }));
      },

      toggleVideoSelected: (id) => {
        set((s) => ({
          selectedVideoIds: s.selectedVideoIds.includes(id) ? s.selectedVideoIds.filter((x) => x !== id) : [...s.selectedVideoIds, id],
        }));
      },

      clearSelection: () => {
        set({ selectedVideoIds: [] });
      },

      setOpenModal: (openModal) => {
        set({ openModal });
      },

      setView: (view) => {
        set({ view });
        saveView(browserStorage(), view);
      },

      setDragActive: (dragActive) => {
        if (get().dragActive !== dragActive) set({ dragActive });
      },
    };
  });
}

export const appStore = createAppStore(defaultApi);

export function useAppStore<T>(selector: (state: AppState) => T): T {
  return useStore(appStore, selector);
}
