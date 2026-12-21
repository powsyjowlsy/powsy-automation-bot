import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "../src/components/CopyButton";

function mockClipboard(writeText: (t: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

describe("CopyButton", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("copies the text and says so", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    mockClipboard(writeText);
    render(<CopyButton text="the prompt" label="Copy prompt" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("the prompt");
  });

  it("shows an inline error instead of Copied when the clipboard refuses", async () => {
    mockClipboard(() => Promise.reject(new Error("denied")));
    render(<CopyButton text="x" label="Copy caption" ariaLabel="Copy TikTok caption" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy TikTok caption" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't copy/);
    expect(screen.queryByText("Copied")).toBeNull();
  });
});
