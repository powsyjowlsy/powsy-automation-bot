import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "../src/components/Modal";

function Harness({ allowClose }: { readonly allowClose: () => boolean }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open settings
      </button>
      {open && (
        <Modal
          title="Posting settings"
          onRequestClose={allowClose}
          onClosed={() => {
            setOpen(false);
          }}
        >
          <p>Body</p>
        </Modal>
      )}
    </>
  );
}

describe("Modal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes on Escape and gives focus back to the opener", () => {
    render(<Harness allowClose={() => true} />);
    const opener = screen.getByRole("button", { name: "Open settings" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = document.querySelector("dialog");
    expect(dialog?.hasAttribute("open")).toBe(true);
    fireEvent(dialog as HTMLDialogElement, new Event("cancel", { cancelable: true }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("stays open when the owner refuses the close", () => {
    render(<Harness allowClose={() => false} />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Posting settings" }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector("dialog")?.hasAttribute("open")).toBe(true);
  });
});
