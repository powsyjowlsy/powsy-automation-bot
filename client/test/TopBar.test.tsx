import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HandoffView } from "../src/batch/HandoffView";
import { TopBar } from "../src/components/TopBar";
import { appStore } from "../src/store/useAppStore";
import { finding, makeBatch } from "./batchFixtures";

const audit = (ok: boolean) => ({
  batchId: "b1",
  at: "2026-12-21T10:05:00.000Z",
  ok,
  findings: ok ? [] : [finding("blocking", "TikTok caption is missing.")],
  cliCallsUsed: 2,
  cliCallsBudget: 40,
});
const ready = () => makeBatch({ state: "done", stage: "finished", audit: audit(true) });

const scrollIntoView = vi.fn();

function renderBar(): { readonly bar: HTMLElement; readonly menu: () => HTMLElement } {
  const view = render(
    <>
      <TopBar theme="light" onThemeChange={() => undefined} />
      <HandoffView batchId="b1" />
    </>,
  );
  const bar = view.container.querySelector<HTMLElement>(".topbar-actions");
  if (bar === null) throw new Error("no bar");
  return {
    bar,
    menu: () => {
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      const panel = view.container.querySelector<HTMLElement>(".header-menu > .header-menu-panel");
      if (panel === null) throw new Error("no menu");
      return panel;
    },
  };
}

const handButton = (container: HTMLElement): HTMLElement => within(container).getByRole("button", { name: "Hand to Claude" });
const reasonOf = (button: HTMLElement): string | null | undefined => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
const heading = (): HTMLElement => screen.getByRole("heading", { name: "Hand to Claude" });

describe("TopBar", () => {
  beforeEach(() => {
    appStore.setState({ batch: null, openModal: { kind: "none" } });
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    scrollIntoView.mockClear();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    Reflect.deleteProperty(window.HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  });

  it.each([
    ["no batch", null, "Run a batch first"],
    ["a running batch", makeBatch(), "Wait for the batch to finish"],
    ["a waiting batch", makeBatch({ state: "waiting" }), "Wait for the batch to finish"],
    ["a failed batch", makeBatch({ state: "failed" }), "The batch failed. See the Bot log."],
    ["a failed audit", makeBatch({ state: "done", audit: audit(false) }), "The audit found problems to fix"],
  ])("says why Hand to Claude is off with %s, and pressing does nothing", (_name, batch, reason) => {
    appStore.setState({ batch });
    const { bar, menu } = renderBar();
    for (const container of [bar, menu()]) {
      const button = handButton(container);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.getAttribute("title")).toBe(reason);
      expect(reasonOf(button)).toBe(reason);
      button.focus();
      expect(document.activeElement).toBe(button);
      fireEvent.click(button);
      expect(document.activeElement).toBe(button);
    }
    expect(scrollIntoView).not.toHaveBeenCalled();
    // The press did not close the menu either.
    expect(screen.getByRole("button", { name: "Close menu" })).toBeTruthy();
  });

  it("shows the reason as text in the menu and hides it in the bar", () => {
    const { bar, menu } = renderBar();
    expect(within(bar).getByText("Run a batch first").className).toBe("visually-hidden");
    expect(within(menu()).getByText("Run a batch first").className).toBe("field-hint");
  });

  it("scrolls to the Hand to Claude heading and focuses it", () => {
    appStore.setState({ batch: ready() });
    const { bar } = renderBar();
    const button = handButton(bar);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    fireEvent.click(button);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(document.activeElement).toBe(heading());
  });

  it("jumps without smooth scrolling under reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    appStore.setState({ batch: ready() });
    fireEvent.click(handButton(renderBar().bar));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
  });

  it("closes the menu when its Hand to Claude is pressed", () => {
    appStore.setState({ batch: ready() });
    const { menu } = renderBar();
    fireEvent.click(handButton(menu()));
    expect(screen.getByRole("button", { name: "Open menu" })).toBeTruthy();
    expect(document.activeElement).toBe(heading());
  });

  it("closes the menu when focus moves on past it", () => {
    render(
      <>
        <TopBar theme="light" onThemeChange={() => undefined} />
        <button type="button">After</button>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const close = screen.getByRole("button", { name: "Close menu" });
    act(() => {
      close.focus();
      document.querySelector<HTMLElement>(".header-menu > .header-menu-panel button")?.focus();
    });
    expect(screen.queryByRole("button", { name: "Close menu" })).not.toBeNull();
    act(() => {
      screen.getByRole("button", { name: "After" }).focus();
    });
    expect(screen.queryByRole("button", { name: "Close menu" })).toBeNull();
  });

  it("puts each copy in its width band", () => {
    const { bar, menu } = renderBar();
    const panel = menu();
    const band = (el: HTMLElement): string | undefined => el.closest("[class*='bar-'], [class*='menu-mid'], [class*='menu-narrow']")?.className;
    expect(band(handButton(bar))).toBe("bar-wide-only");
    expect(band(handButton(panel))).toBe("menu-mid");
    expect(band(within(bar).getByRole("radio", { name: "Office" }))).toBe("bar-mid-up");
    expect(band(within(panel).getByRole("radio", { name: "Office" }))).toBe("menu-narrow");
    expect(band(within(bar).getByRole("button", { name: "Run everything" }))).toBe("bar-mid-up bar-run");
    expect(within(panel).queryByRole("button", { name: "Run everything" })).toBeNull();
    for (const name of ["Help", "Switch to dark theme"]) expect(band(within(bar).getByRole("button", { name }))).toBe("bar-wide-only");
    for (const name of ["Checking engines", "Switch to dark theme", "How to use", "Setup guide"]) {
      expect(band(within(panel).getByRole("button", { name }))).toBe("menu-mid");
    }
  });

  it.each([
    ["How to use", "help"],
    ["Setup guide", "setup"],
    ["Checking engines", "engines"],
  ])("closes the menu and focuses its button before opening %s", (name, kind) => {
    const { menu } = renderBar();
    fireEvent.click(within(menu()).getByRole("button", { name }));
    expect(appStore.getState().openModal).toEqual({ kind });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open menu" }));
  });
});
