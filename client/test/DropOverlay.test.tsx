import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DropOverlay } from "../src/components/DropOverlay";
import { appStore } from "../src/store/useAppStore";
import { DropZone } from "../src/videos/DropZone";

const BANNER = "Drop the videos to add them";
const video = new File(["x"], "clip.mp4", { type: "video/mp4" });
const notes = new File(["x"], "notes.txt", { type: "text/plain" });

interface Options {
  readonly types?: readonly string[];
  readonly files?: readonly File[];
  readonly target?: EventTarget;
  readonly x?: number;
  readonly y?: number;
  readonly relatedTarget?: EventTarget | null;
}

/* jsdom has no DataTransfer or DragEvent, so a plain event carries the parts the app reads. */
function drag(type: string, options: Options = {}): Event {
  const { types = ["Files"], files = [video], target = document.body, x = 200, y = 200, relatedTarget = null } = options;
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    dataTransfer: { value: { types, files, dropEffect: "none" } },
    clientX: { value: x },
    clientY: { value: y },
    relatedTarget: { value: relatedTarget },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function pressEscape(): void {
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

function openDialog(): HTMLDialogElement {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  document.body.append(dialog);
  return dialog;
}

const shown = (): boolean => screen.queryByText(BANNER) !== null;
const dragActive = (): boolean => appStore.getState().dragActive;

describe("DropOverlay", () => {
  const original = appStore.getState().enqueueUploads;
  const enqueue = vi.fn<(files: readonly File[]) => void>();

  beforeEach(() => {
    enqueue.mockReset();
    appStore.setState({ enqueueUploads: enqueue, dragActive: false });
  });
  afterEach(() => {
    appStore.setState({ enqueueUploads: original });
    for (const dialog of document.querySelectorAll("body > dialog")) dialog.remove();
  });

  it("shows one status with the banner for a file drag", () => {
    render(<DropOverlay />);
    expect(shown()).toBe(false);
    drag("dragenter");
    expect(screen.getByRole("status").textContent).toBe(BANNER);
    expect(screen.getAllByText(BANNER)).toHaveLength(1);
    expect(dragActive()).toBe(true);
  });

  it("stays while the drag moves on to another element at the window's edge", () => {
    render(<DropOverlay />);
    drag("dragenter");
    drag("dragenter");
    drag("dragleave", { x: 0, y: 0, relatedTarget: document.body });
    expect(shown()).toBe(true);
    drag("dragleave", { x: 0, y: 0 });
    expect(shown()).toBe(false);
  });

  it("shows on dragover too, and allows the drop", () => {
    render(<DropOverlay />);
    expect(drag("dragover").defaultPrevented).toBe(true);
    expect(shown()).toBe(true);
  });

  it("ignores text and link drags", () => {
    render(<DropOverlay />);
    const types = ["text/plain", "text/uri-list"];
    drag("dragenter", { types, files: [] });
    expect(drag("dragover", { types, files: [] }).defaultPrevented).toBe(false);
    expect(drag("drop", { types, files: [] }).defaultPrevented).toBe(false);
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("stays up while the drag moves between nested elements", () => {
    render(<DropOverlay />);
    drag("dragenter");
    drag("dragenter");
    drag("dragleave");
    expect(shown()).toBe(true);
    drag("dragleave");
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
  });

  it.each([
    ["left", 0, 200],
    ["top", 200, 0],
    ["right", window.innerWidth, 200],
    ["bottom", 200, window.innerHeight],
  ])("hides at once when the drag leaves the window at the %s edge", (_edge, x, y) => {
    render(<DropOverlay />);
    drag("dragenter");
    drag("dragenter");
    drag("dragleave", { x, y });
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
  });

  it("uploads every dropped file once, unfiltered, and hides", () => {
    render(<DropOverlay />);
    drag("dragenter");
    const drop = drag("drop", { files: [video, notes] });
    expect(drop.defaultPrevented).toBe(true);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith([video, notes]);
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
  });

  it("does not upload when a drop carries no file", () => {
    render(<DropOverlay />);
    expect(drag("drop", { files: [] }).defaultPrevented).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("uploads once when the drop lands on the Videos card", () => {
    const { container } = render(
      <>
        <DropZone />
        <DropOverlay />
      </>,
    );
    const zone = container.querySelector(".dropzone");
    if (zone === null) throw new Error("no drop zone");
    drag("dragenter", { target: zone });
    drag("dragover", { target: zone });
    drag("drop", { target: zone });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(false);
  });

  it("hides on a drop that something else already handled", () => {
    render(<DropOverlay />);
    drag("dragenter");
    const handled = (e: Event): void => {
      e.preventDefault();
    };
    document.body.addEventListener("drop", handled);
    drag("drop");
    document.body.removeEventListener("drop", handled);
    expect(enqueue).not.toHaveBeenCalled();
    expect(shown()).toBe(false);
  });

  it("hides on dragend", () => {
    render(<DropOverlay />);
    drag("dragenter");
    drag("dragend");
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
  });

  it("stays hidden after Escape until the drag leaves and comes back", () => {
    render(<DropOverlay />);
    drag("dragenter");
    pressEscape();
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
    drag("dragover");
    drag("dragenter");
    drag("dragleave");
    drag("dragover");
    expect(shown()).toBe(false);
    drag("dragleave");
    drag("dragenter");
    expect(shown()).toBe(true);
  });

  it("is not affected by Escape when nothing is being dragged", () => {
    render(<DropOverlay />);
    pressEscape();
    drag("dragenter");
    expect(shown()).toBe(true);
  });

  it("shows nothing over an open dialog and swallows the drop", () => {
    render(<DropOverlay />);
    openDialog();
    drag("dragenter");
    expect(drag("dragover").defaultPrevented).toBe(true);
    expect(shown()).toBe(false);
    expect(dragActive()).toBe(false);
    expect(drag("drop").defaultPrevented).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("hides when a dialog opens during a drag and returns when it closes", () => {
    render(<DropOverlay />);
    drag("dragenter");
    const dialog = openDialog();
    drag("dragover");
    expect(shown()).toBe(false);
    dialog.remove();
    drag("dragover");
    expect(shown()).toBe(true);
    drag("dragleave");
    expect(shown()).toBe(false);
  });

  it("removes its listeners and clears the store on unmount", () => {
    const { unmount } = render(<DropOverlay />);
    drag("dragenter");
    unmount();
    expect(dragActive()).toBe(false);
    drag("dragenter");
    expect(drag("dragover").defaultPrevented).toBe(false);
    drag("drop");
    expect(dragActive()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
