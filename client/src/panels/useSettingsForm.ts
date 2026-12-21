import { BOT_REGISTRY, type BotId, type BotParamsMap } from "@powsy/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api as defaultApi, type Api } from "../api";
import { clearFieldError, friendlyMessage, issuesFromZod, toFriendlyFieldErrors, type FieldErrors } from "../lib/issues";
import { getIn, setIn } from "../lib/paths";
import { messageOf } from "../store/useAppStore";

/** What a field needs from its form. Paths are dotted, as the server reports issues. */
export interface FormApi {
  readonly values: unknown;
  readonly errorFor: (path: string) => string | undefined;
  readonly valueAt: (path: string) => unknown;
  readonly set: (path: string, value: unknown) => void;
  readonly blur: (path: string) => void;
  readonly disabled: boolean;
}

export type LoadState = "loading" | "ready" | "failed";

export interface SettingsForm<K extends BotId> extends FormApi {
  readonly values: BotParamsMap[K] | null;
  readonly loadState: LoadState;
  readonly loadError: string | null;
  readonly savedWasInvalid: boolean;
  readonly errors: FieldErrors;
  readonly saveError: string | null;
  readonly saving: boolean;
  readonly dirty: boolean;
  /** Bumps after a failed submit, so the form can focus its first invalid field. */
  readonly focusToken: number;
  readonly resetToDefaults: () => void;
  /** Validates, saves, and resolves true when the server accepted the settings. */
  readonly submit: () => Promise<boolean>;
}

function within(key: string, path: string): boolean {
  return key === path || key.startsWith(`${path}.`);
}

export function useSettingsForm<K extends BotId>(id: K, api: Api = defaultApi): SettingsForm<K> {
  const bot = BOT_REGISTRY[id];
  const [values, setValues] = useState<BotParamsMap[K] | null>(null);
  const [baseline, setBaseline] = useState<string>("");
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedWasInvalid, setSavedWasInvalid] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [focusToken, setFocusToken] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    api.fetchBotSettings(id, ac.signal).then(
      (loaded) => {
        setValues(loaded.params);
        setBaseline(JSON.stringify(loaded.params));
        setSavedWasInvalid(loaded.savedWasInvalid);
        setLoadState("ready");
      },
      (err: unknown) => {
        if (ac.signal.aborted) return;
        setLoadError(messageOf(err));
        setLoadState("failed");
      },
    );
    return () => {
      ac.abort();
    };
  }, [api, id]);

  const set = useCallback((path: string, value: unknown) => {
    setValues((v) => (v === null ? v : setIn(v, path, value)));
    setErrors((e) => clearFieldError(e, path));
    setSaveError(null);
  }, []);

  const blur = useCallback(
    (path: string) => {
      if (values === null) return;
      const result = bot.schema.safeParse(values);
      const fresh = result.success ? {} : toFriendlyFieldErrors(issuesFromZod(result.error));
      setErrors((prev) => {
        const next: Record<string, string> = {};
        for (const [k, m] of Object.entries(prev)) if (!within(k, path)) next[k] = m;
        for (const [k, m] of Object.entries(fresh)) if (within(k, path)) next[k] = m;
        return next;
      });
    },
    [bot, values],
  );

  const resetToDefaults = useCallback(() => {
    setValues(structuredClone(bot.defaults));
    setErrors({});
    setSaveError(null);
  }, [bot]);

  const submit = useCallback(async (): Promise<boolean> => {
    if (values === null) return false;
    const result = bot.schema.safeParse(values);
    if (!result.success) {
      setErrors(toFriendlyFieldErrors(issuesFromZod(result.error)));
      setSaveError("Some settings are not valid. Fix the marked fields.");
      setFocusToken((n) => n + 1);
      return false;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await api.saveBotSettings(id, result.data);
      setValues(saved.params);
      setBaseline(JSON.stringify(saved.params));
      setSavedWasInvalid(false);
      setErrors({});
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.issues !== undefined && err.issues.length > 0) {
        setErrors(toFriendlyFieldErrors(err.issues));
        setFocusToken((n) => n + 1);
      }
      setSaveError(err instanceof ApiError ? friendlyMessage(err.message) : messageOf(err));
      return false;
    } finally {
      setSaving(false);
    }
  }, [api, bot, id, values]);

  const errorFor = useCallback((path: string) => errors[path], [errors]);
  const valueAt = useCallback((path: string) => getIn(values, path), [values]);
  const dirty = useMemo(() => values !== null && JSON.stringify(values) !== baseline, [values, baseline]);

  return {
    values,
    loadState,
    loadError,
    savedWasInvalid,
    errors,
    saveError,
    saving,
    dirty,
    focusToken,
    errorFor,
    valueAt,
    set,
    blur,
    disabled: saving || values === null,
    resetToDefaults,
    submit,
  };
}

/** Focuses the first marked field in document order; a marked group focuses its first control. */
export function focusFirstInvalid(root: HTMLElement): HTMLElement | null {
  const marked = root.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]');
  if (marked === null) return null;
  const target =
    marked.matches("input, textarea, button") ? marked : marked.querySelector<HTMLElement>("input:not([disabled]), textarea, button:not([disabled])");
  target?.focus({ preventScroll: false });
  return target;
}
