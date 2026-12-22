import { useEffect, useState, type ReactElement } from "react";
import { UploadIcon } from "../icons";
import { dragReducer, isFileDrag, type DragCounter } from "../lib/dragFiles";
import { useAppStore } from "../store/useAppStore";

function dialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

function leftWindow(e: DragEvent): boolean {
  if (e.relatedTarget !== null) return false;
  return e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;
}

/** Takes files dropped anywhere on the page. */
export function DropOverlay(): ReactElement {
  const enqueueUploads = useAppStore((s) => s.enqueueUploads);
  const setDragActive = useAppStore((s) => s.setDragActive);
  const [active, setActive] = useState(false);

  useEffect(() => {
    let counter: DragCounter = { depth: 0 };
    // Set by Escape; lasts until the drag is off the page.
    let dismissed = false;

    const update = (event: "enter" | "leave" | "reset"): void => {
      counter = dragReducer(counter, event);
      if (counter.depth === 0) dismissed = false;
      const next = counter.depth > 0 && !dismissed;
      setActive(next);
      setDragActive(next);
    };

    const onEnter = (e: DragEvent): void => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      update(dialogOpen() ? "reset" : "enter");
    };
    const onOver = (e: DragEvent): void => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      // Also with a dialog open: otherwise a drop makes the browser open the file.
      e.preventDefault();
      if (dialogOpen()) update("reset");
      else if (counter.depth === 0) update("enter");
    };
    const onLeave = (e: DragEvent): void => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      update(leftWindow(e) ? "reset" : "leave");
    };
    const onDrop = (e: DragEvent): void => {
      update("reset");
      // Already handled, for example by the drop zone in the Videos card.
      if (e.defaultPrevented || !isFileDrag(e.dataTransfer?.types)) return;
      e.preventDefault();
      if (dialogOpen()) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) enqueueUploads(files);
    };
    const onEnd = (): void => {
      update("reset");
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || counter.depth === 0) return;
      dismissed = true;
      setActive(false);
      setDragActive(false);
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", onEnd);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", onEnd);
      window.removeEventListener("keydown", onKey);
      setDragActive(false);
    };
  }, [enqueueUploads, setDragActive]);

  // The status region stays mounted so screen readers announce the text when it appears.
  return (
    <div role="status">
      {active ? (
        <div className="drop-overlay">
          <div className="drop-banner">
            <UploadIcon className="icon drop-banner-icon" />
            <span>Drop the videos to add them</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
