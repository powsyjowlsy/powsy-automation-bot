import { renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFrameLoop } from "../src/office/useFrameLoop";

const frames = new Map<number, () => void>();
let nextHandle = 0;
let requests = 0;
let visibility: DocumentVisibilityState = "visible";

/** Runs the frames booked so far, as one display refresh would. */
function refresh(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const run of due) run();
}

function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  frames.clear();
  requests = 0;
  visibility = "visible";
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    requests += 1;
    nextHandle += 1;
    frames.set(nextHandle, callback);
    return nextHandle;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames.delete(handle);
  });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useFrameLoop", () => {
  it("runs, stops while hidden, resumes and stops on unmount", () => {
    vi.spyOn(Date, "now").mockReturnValue(4200);
    const onFrame = vi.fn();
    const hook = renderHook(() => {
      useFrameLoop(onFrame, true);
    });
    refresh();
    refresh();
    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(onFrame).toHaveBeenLastCalledWith(4200);

    setVisibility("hidden");
    expect(frames.size).toBe(0);
    setVisibility("visible");
    setVisibility("visible");
    expect(frames.size).toBe(1);
    refresh();
    expect(onFrame).toHaveBeenCalledTimes(3);

    hook.unmount();
    expect(frames.size).toBe(0);
    setVisibility("visible");
    expect(frames.size).toBe(0);
  });

  it("waits for the page to be shown", () => {
    visibility = "hidden";
    renderHook(() => {
      useFrameLoop(vi.fn(), true);
    });
    expect(requests).toBe(0);
    setVisibility("visible");
    expect(frames.size).toBe(1);
  });

  it("has a single loop under strict mode", () => {
    const onFrame = vi.fn();
    const hook = renderHook(
      () => {
        useFrameLoop(onFrame, true);
      },
      { wrapper: StrictMode },
    );
    expect(frames.size).toBe(1);
    refresh();
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);
    hook.unmount();
    expect(frames.size).toBe(0);
  });

  it("asks for no frame while not running", () => {
    renderHook(() => {
      useFrameLoop(vi.fn(), false);
    });
    expect(requests).toBe(0);
  });

  it("uses the newest callback without restarting", () => {
    const first = vi.fn();
    const second = vi.fn();
    const hook = renderHook(
      ({ onFrame }) => {
        useFrameLoop(onFrame, true);
      },
      { initialProps: { onFrame: first } },
    );
    hook.rerender({ onFrame: second });
    expect(requests).toBe(1);
    refresh();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
