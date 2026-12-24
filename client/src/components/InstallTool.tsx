import { TOOLS, type ToolId, type ToolStatus } from "@powsy/shared";
import type { ReactElement } from "react";
import { FailIcon } from "../icons";
import { useAppStore } from "../store/useAppStore";

const FINISH = "Finish in the window that opened, or close it to stop.";

/** Null until the server has said it. */
export function useToolStatus(tool: ToolId): ToolStatus | null {
  return useAppStore((s) => s.tools?.tools.find((t) => t.tool === tool) ?? null);
}

function words(tool: ToolId, status: ToolStatus | null, otherwise: string | null, namesTool: boolean): string | null {
  const { name } = TOOLS[tool];
  switch (status?.state) {
    case "installing":
      return namesTool ? `Installing ${name}. ${FINISH}` : FINISH;
    case "checking":
      return `Looking for ${name} on this computer.`;
    default:
      return status?.canInstall === true ? "A window opens. Answer the questions there. Powsy looks again when it closes." : otherwise;
  }
}

interface InstallToolProps {
  readonly tool: ToolId;
  /** What to do when the app can't install it. */
  readonly otherwise: string | null;
  /** For a place that doesn't show or announce an install in another way. */
  readonly standsAlone?: boolean;
}

/** For a tool that is not on this computer: a button that installs it, or the page of its makers. */
export function InstallTool({ tool, otherwise, standsAlone = false }: InstallToolProps): ReactElement {
  const { name, page } = TOOLS[tool];
  const status = useToolStatus(tool);
  const pending = useAppStore((s) => s.toolPending !== null);
  const refused = useAppStore((s) => s.toolErrors[tool]);
  const installTool = useAppStore((s) => s.installTool);

  const text = words(tool, status, otherwise, standsAlone);
  const problem = refused ?? status?.problem ?? null;
  const idle = status === null || status.state === "idle";
  const canInstall = status?.canInstall === true;
  return (
    <div className="install-tool">
      {text !== null && (
        <p className="connection-text" {...(standsAlone ? { role: "status" } : {})}>
          {text}
        </p>
      )}
      {idle && problem !== null && (
        <p className="inline-error" role="alert">
          <FailIcon className="icon" />
          <span>{problem}</span>
        </p>
      )}
      {idle && (
        <div className="actions">
          {canInstall && (
            <button
              type="button"
              className="button"
              aria-disabled={pending}
              onClick={() => {
                if (!pending) void installTool(tool);
              }}
            >
              Install {name}
            </button>
          )}
          {(!canInstall || problem !== null) && (
            <a className="connection-link" href={page} target="_blank" rel="noreferrer">
              Open the official {name} page
            </a>
          )}
        </div>
      )}
    </div>
  );
}
