import type { ReactElement } from "react";
import { useAppStore } from "../store/useAppStore";

/** Which version of the app this is, as the server says. Nothing until it has answered. */
export function AppVersion(): ReactElement | null {
  const version = useAppStore((s) => s.connections?.appVersion);
  return version === undefined ? null : <p className="muted small">Powsy version {version}</p>;
}
