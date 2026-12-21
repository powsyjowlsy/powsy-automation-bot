import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRM_WINDOW_MS, ConfirmButton } from "../src/components/ConfirmButton";

describe("ConfirmButton", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks once, then acts on the second press", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Reset to defaults" confirmLabel="Press again to reset" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Press again to reset" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Reset to defaults" })).toBeTruthy();
  });

  it("disarms after 4 seconds", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Close" confirmLabel="Press again to close without saving" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    act(() => {
      vi.advanceTimersByTime(CONFIRM_WINDOW_MS);
    });
    expect(CONFIRM_WINDOW_MS).toBe(4000);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("acts at once when nothing would be lost", () => {
    const onConfirm = vi.fn();
    render(<ConfirmButton label="Close" confirmLabel="Press again" onConfirm={onConfirm} needsConfirm={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
