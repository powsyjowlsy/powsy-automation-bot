import { BOT_REGISTRY, type BotId } from "@powsy/shared";
import { useCallback, useEffect, useRef, useState, type ReactElement, type SubmitEvent } from "react";
import { api as defaultApi, type Api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { Modal, useModalClose } from "../components/Modal";
import { FailIcon, InfoIcon } from "../icons";
import { useAppStore } from "../store/useAppStore";
import { EditorForm } from "./forms/EditorForm";
import { LoaderForm } from "./forms/LoaderForm";
import { ManagerForm } from "./forms/ManagerForm";
import { PostingForm } from "./forms/PostingForm";
import { RvsForm } from "./forms/RvsForm";
import { SchedulerForm } from "./forms/SchedulerForm";
import { SeoForm } from "./forms/SeoForm";
import { focusFirstInvalid, useSettingsForm, type FormApi } from "./useSettingsForm";

const FORMS: Readonly<Record<BotId, (props: { readonly form: FormApi; readonly api: Api }) => ReactElement>> = {
  loader: LoaderForm,
  editor: EditorForm,
  rvs: RvsForm,
  seo: SeoForm,
  scheduler: SchedulerForm,
  manager: ManagerForm,
  posting: PostingForm,
};

const ESCAPE_WINDOW_MS = 4000;

function SettingsBody({
  id,
  api,
  escapeArmed,
  onDirtyChange,
}: {
  readonly id: BotId;
  readonly api: Api | undefined;
  readonly escapeArmed: boolean;
  readonly onDirtyChange: (dirty: boolean) => void;
}): ReactElement {
  const form = useSettingsForm(id, api);
  const close = useModalClose();
  const refreshBots = useAppStore((s) => s.refreshBots);
  const refreshLoaderFormats = useAppStore((s) => s.refreshLoaderFormats);
  const formRef = useRef<HTMLFormElement>(null);
  const [orphans, setOrphans] = useState<readonly string[]>([]);
  const Fields = FORMS[id];

  useEffect(() => {
    onDirtyChange(form.dirty);
  }, [form.dirty, onDirtyChange]);

  // After a failed save: focus the first marked field, and list messages no field shows.
  useEffect(() => {
    const el = formRef.current;
    if (form.focusToken === 0 || el === null) return;
    focusFirstInvalid(el);
    setOrphans(
      Object.entries(form.errors)
        .filter(([path]) => el.querySelector(`[data-path="${CSS.escape(path)}"]`) === null)
        .map(([, message]) => message),
    );
  }, [form.focusToken, form.errors]);

  const onSubmit = (e: SubmitEvent<HTMLFormElement>): void => {
    e.preventDefault();
    void form.submit().then((ok) => {
      if (!ok) return;
      void refreshBots();
      if (id === "loader") void refreshLoaderFormats();
      close();
    });
  };

  if (form.loadState === "loading") {
    return (
      <div className="modal-body">
        <p className="muted">Loading settings...</p>
      </div>
    );
  }
  if (form.loadState === "failed" || form.values === null) {
    return (
      <div className="modal-body">
        <p className="inline-error" role="alert">
          <FailIcon className="icon" />
          <span>{form.loadError ?? "The settings could not be loaded."}</span>
        </p>
      </div>
    );
  }

  return (
    <form ref={formRef} className="modal-form" noValidate onSubmit={onSubmit} aria-label={`${BOT_REGISTRY[id].name} settings`}>
      <div className="modal-body">
        <p className="muted">{BOT_REGISTRY[id].summary}</p>
        {form.savedWasInvalid && (
          <p className="inline-note">
            <InfoIcon className="icon" />
            <span>Your saved settings no longer fit this version, so the defaults are in use until you save.</span>
          </p>
        )}
        {form.saveError !== null && (
          <div className="inline-error" role="alert">
            <FailIcon className="icon" />
            <div>
              <p>{form.saveError}</p>
              {orphans.length > 0 && (
                <ul>
                  {orphans.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
        <Fields form={form} api={api ?? defaultApi} />
      </div>
      <div className="modal-foot">
        <ConfirmButton
          label="Reset to defaults"
          confirmLabel="Press again to reset"
          needsConfirm={form.dirty}
          className="button button-danger"
          disabled={form.saving}
          onConfirm={form.resetToDefaults}
        />
        <div className="foot-group">
          {escapeArmed && (
            <span className="muted small" role="status">
              Unsaved changes. Press Escape or the close button again to close without saving.
            </span>
          )}
          <ConfirmButton
            label="Close"
            confirmLabel="Press again to close without saving"
            needsConfirm={form.dirty}
            className="button button-quiet"
            onConfirm={close}
          />
          <button type="submit" className="button" disabled={form.saving} aria-busy={form.saving}>
            {form.saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </form>
  );
}

export function BotSettingsModal({ id, onClosed, api }: { readonly id: BotId; readonly onClosed: () => void; readonly api?: Api }): ReactElement {
  const [escapeArmed, setEscapeArmed] = useState(false);
  const timer = useRef<number | null>(null);
  // The shell asks whether the form is dirty before an Escape or header close.
  const dirty = useRef(false);
  const onDirtyChange = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const onRequestClose = (): boolean => {
    if (!dirty.current || escapeArmed) return true;
    setEscapeArmed(true);
    timer.current = window.setTimeout(() => {
      setEscapeArmed(false);
    }, ESCAPE_WINDOW_MS);
    return false;
  };

  return (
    <Modal title={`${BOT_REGISTRY[id].name} settings`} onClosed={onClosed} onRequestClose={onRequestClose} wide>
      <SettingsBody id={id} api={api} escapeArmed={escapeArmed} onDirtyChange={onDirtyChange} />
    </Modal>
  );
}
