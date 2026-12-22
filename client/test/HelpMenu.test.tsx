import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { HelpMenu } from "../src/components/HelpMenu";
import { appStore } from "../src/store/useAppStore";

class SilentEventSource {
  readonly readyState = 0;
  onopen = null;
  onerror = null;
  addEventListener(): void {}
  close(): void {}
}

const trigger = (): HTMLElement => screen.getByRole("button", { name: "Help" });
const item = (name: string): HTMLElement => screen.getByRole("menuitem", { name });
const isOpen = (): boolean => trigger().getAttribute("aria-expanded") === "true";

function setup() {
  const user = userEvent.setup();
  render(
    <>
      <HelpMenu />
      <button type="button">After</button>
    </>,
  );
  return user;
}

describe("HelpMenu", () => {
  beforeEach(() => {
    appStore.setState({ openModal: { kind: "none" }, view: "office", log: [], batch: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is a closed menu button with a named menu of two items", async () => {
    const user = setup();
    expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
    expect(isOpen()).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(trigger());
    expect(screen.getByRole("menu", { name: "Help" })).toBeTruthy();
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["How to use", "Setup guide"]);
    expect(document.activeElement).toBe(item("How to use"));
  });

  it.each([
    ["{Enter}", "How to use"],
    [" ", "How to use"],
    ["{ArrowDown}", "How to use"],
    ["{ArrowUp}", "Setup guide"],
  ])("opens with %s on %s", async (key, name) => {
    const user = setup();
    trigger().focus();
    await user.keyboard(key);
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(item(name));
  });

  it("moves with the arrows, wrapping, and with Home and End", async () => {
    const user = setup();
    await user.click(trigger());
    const expectFocus = async (key: string, name: string): Promise<void> => {
      await user.keyboard(key);
      expect(document.activeElement).toBe(item(name));
      expect(item(name).tabIndex).toBe(0);
      expect(screen.getAllByRole("menuitem").filter((i) => i.tabIndex === 0)).toHaveLength(1);
    };
    await expectFocus("{ArrowDown}", "Setup guide");
    await expectFocus("{ArrowDown}", "How to use");
    await expectFocus("{ArrowUp}", "Setup guide");
    await expectFocus("{Home}", "How to use");
    await expectFocus("{End}", "Setup guide");
  });

  it("closes on Escape, refocuses the button and keeps the key to itself", async () => {
    const user = setup();
    await user.click(trigger());
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    await user.keyboard("{Escape}");
    document.removeEventListener("keydown", outer);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger());
    expect(outer).not.toHaveBeenCalled();
  });

  it("closes on Tab and moves on", async () => {
    const user = setup();
    await user.click(trigger());
    await user.tab();
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "After" }));
  });

  it("keeps the keyboard after a click between the items", async () => {
    const user = setup();
    await user.click(trigger());
    await user.click(screen.getByRole("menu"));
    expect(isOpen()).toBe(true);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("Setup guide"));
    await user.click(screen.getByRole("menu"));
    await user.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("closes when the window crosses the width where it is hidden", async () => {
    let crossed: () => void = () => undefined;
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: (_: string, run: () => void) => {
        crossed = run;
      },
      removeEventListener: () => undefined,
    }));
    const user = setup();
    await user.click(trigger());
    act(() => {
      crossed();
    });
    expect(isOpen()).toBe(false);
  });

  it("closes on a click outside, and on a second press of the button", async () => {
    const user = setup();
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: "After" }));
    expect(isOpen()).toBe(false);
    await user.click(trigger());
    await user.click(trigger());
    expect(isOpen()).toBe(false);
  });

  it.each(["{Enter}", " "])("activates the focused item with %s", async (key) => {
    const user = setup();
    await user.click(trigger());
    await user.keyboard("{ArrowDown}");
    await user.keyboard(key);
    expect(appStore.getState().openModal).toEqual({ kind: "setup" });
    expect(isOpen()).toBe(false);
  });

  it("opens the Setup guide, and closing it returns focus to Help", async () => {
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    vi.stubGlobal("EventSource", SilentEventSource);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const user = userEvent.setup();
    render(<App initialTheme="light" />);
    await user.click(trigger());
    await user.click(item("Setup guide"));
    const dialog = screen.getByRole("dialog", { name: "Setup guide" });
    // jsdom has no dialog cancel on Escape, so send the event the browser would.
    act(() => {
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(trigger());
  });
});
