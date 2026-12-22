import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { VIEW_KEY } from "../src/lib/viewPref";
import { appStore } from "../src/store/useAppStore";

class SilentEventSource {
  readonly readyState = 0;
  onopen = null;
  onerror = null;
  addEventListener(): void {}
  close(): void {}
}

describe("App views", () => {
  beforeEach(() => {
    window.localStorage.clear();
    appStore.setState({ view: "office", log: [], batch: null });
    // Requests stay pending, so nothing leaves the test.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    vi.stubGlobal("EventSource", SilentEventSource);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens on the Office and swaps to the Canvas, one view at a time", async () => {
    const user = userEvent.setup();
    render(<App initialTheme="light" />);
    expect(screen.getByRole("heading", { name: "Office" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Bots" })).toBeNull();

    await user.click(screen.getByRole("radio", { name: "Canvas" }));
    expect(screen.getByRole("heading", { name: "Bots" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Office" })).toBeNull();
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("canvas");
  });

  it("offers the switch in the header menu too", async () => {
    const user = userEvent.setup();
    render(<App initialTheme="light" />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(screen.getAllByRole("radio", { name: "Office" })).toHaveLength(2);
  });
});
