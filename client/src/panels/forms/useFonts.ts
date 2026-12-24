import type { CaptionFont } from "@powsy/shared";
import { useCallback, useEffect, useState } from "react";
import type { Api, FontAction } from "../../api";
import { messageOf } from "../../store/useAppStore";

export interface FontLibrary {
  /** Null until the list has arrived. */
  readonly fonts: readonly CaptionFont[] | null;
  readonly loadError: string | null;
  readonly reload: () => void;
  /** Fonts being downloaded or removed now. */
  readonly busy: Readonly<Record<string, FontAction>>;
  /** Why the last download or removal of a font failed. */
  readonly errors: Readonly<Record<string, string>>;
  /** Resolves true when it worked. */
  readonly change: (id: string, action: FontAction) => Promise<boolean>;
}

function without<V>(record: Readonly<Record<string, V>>, id: string): Record<string, V> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
}

export function useFonts(api: Api): FontLibrary {
  const [fonts, setFonts] = useState<readonly CaptionFont[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<Readonly<Record<string, FontAction>>>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    const ac = new AbortController();
    api.fetchFonts(ac.signal).then(
      (list) => {
        if (!ac.signal.aborted) setFonts(list);
      },
      (err: unknown) => {
        if (!ac.signal.aborted) setLoadError(messageOf(err));
      },
    );
    return () => {
      ac.abort();
    };
  }, [api, attempt]);

  const reload = useCallback(() => {
    setLoadError(null);
    setAttempt((n) => n + 1);
  }, []);

  const change = useCallback(
    async (id: string, action: FontAction): Promise<boolean> => {
      setBusy((b) => ({ ...b, [id]: action }));
      setErrors((e) => without(e, id));
      try {
        const fresh = (await api.changeFont(id, action)).find((f) => f.id === id);
        // Only this font: with two downloads at once, the older answer can arrive last.
        if (fresh !== undefined) setFonts((list) => list?.map((f) => (f.id === id ? fresh : f)) ?? null);
        return true;
      } catch (err) {
        setErrors((e) => ({ ...e, [id]: messageOf(err) }));
        return false;
      } finally {
        setBusy((b) => without(b, id));
      }
    },
    [api],
  );

  return { fonts, loadError, reload, busy, errors, change };
}
