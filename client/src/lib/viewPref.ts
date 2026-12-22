export type ViewName = "office" | "canvas";

export const VIEW_KEY = "powsy.view";

/** The browser's local storage, or null where there is none or it is blocked. */
export function browserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Blocked storage throws on access; the app works without a saved view.
    return null;
  }
}

export function loadView(storage: Pick<Storage, "getItem"> | null): ViewName {
  try {
    return storage?.getItem(VIEW_KEY) === "canvas" ? "canvas" : "office";
  } catch {
    // An unreadable choice falls back to the default view.
    return "office";
  }
}

export function saveView(storage: Pick<Storage, "setItem"> | null, view: ViewName): void {
  try {
    storage?.setItem(VIEW_KEY, view);
  } catch {
    // Not fatal: the switch still works, it just won't survive a reload.
  }
}
