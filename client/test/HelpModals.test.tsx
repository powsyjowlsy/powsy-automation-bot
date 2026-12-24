import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { HowToUseModal } from "../src/components/HowToUseModal";
import { SetupGuideModal } from "../src/components/SetupGuideModal";
import { appStore } from "../src/store/useAppStore";
import { makeReport } from "./connectionFixtures";

class SilentEventSource {
  readonly readyState = 0;
  onopen = null;
  onerror = null;
  addEventListener(): void {}
  close(): void {}
}

const items = (): (string | null)[] => within(screen.getByRole("dialog")).getAllByRole("listitem").map((li) => li.textContent);

describe("help modals", () => {
  beforeEach(() => {
    window.localStorage.clear();
    appStore.setState({ openModal: { kind: "none" }, view: "office", log: [], batch: null, connections: null });
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    vi.stubGlobal("EventSource", SilentEventSource);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("How to use lists the steps and the closing note", () => {
    render(<HowToUseModal onClosed={() => undefined} />);
    expect(screen.getByRole("dialog", { name: "How to use" }).querySelector("ol")).not.toBeNull();
    expect(items()).toEqual([
      "Drop your videos anywhere on the page, or press Choose videos in the Videos card. MP4, MOV and WebM work by default.",
      "Open a bot to change its settings: click it in the Office or the Canvas, or use its button in the bot list.",
      "Press Run everything. The Loader checks each video, the Video Editor cuts quiet parts and fits it to 9:16, RVS Revise reviews the edit, Gemini watches and listens to the video, Claude writes the captions, the Scheduler picks the times, and the Bot Manager checks everything.",
      "Watch the bots work in the Office or the Canvas, and follow each step in the Bot log.",
      "When the batch is done and the audit passes, press Hand to Claude. Copy the prompt into Claude in Chrome; it uploads and schedules each post and asks you before any sign-in, payment or new terms.",
      "After Claude has uploaded them, press Mark as handed so the posts aren't offered again.",
    ]);
    expect(screen.getByText("A video usually takes 3 AI calls on your Claude plan or your Google AI plan, plus one for each re-edit. The Bot Manager stops a batch at its AI call budget (40 by default). Your original videos are never changed.")).toBeTruthy();
  });

  it("Setup guide starts with what is needed, then installing, then the sign-in buttons", () => {
    render(<SetupGuideModal onClosed={() => undefined} />);
    const paragraphs = [...screen.getByRole("dialog").querySelectorAll(".help-body p")].map((p) => p.textContent);
    expect(paragraphs.slice(0, 2)).toEqual([
      "You need a paid Claude plan. A Google AI plan is optional: with it, Gemini watches and hears your videos. You pay Anthropic and Google directly. Powsy is free, and its work uses up the quota of your plans.",
      "Powsy is an independent app. Anthropic and Google did not make or approve it.",
    ]);
    expect(paragraphs).toContain("Never share your Powsy data folder. It holds your sign-in.");
    expect(items()).toEqual([
      "Claude Code: open AI Engines and press Install Claude Code. If that button is not there, install it as code.claude.com/docs/en/setup shows.",
      "Antigravity (optional, for Gemini): press Install Antigravity there, or install it as antigravity.google/docs/cli/install shows. Without it, Claude looks at still frames and can't hear speech.",
      "FFmpeg: press Install FFmpeg there. Or type it in a terminal: winget install Gyan.FFmpeg.Essentials on Windows, brew install ffmpeg on a Mac.",
      "In AI Engines, press Sign in to Claude Code. For Gemini, press Sign in to Antigravity. A window opens; finish signing in there.",
      "For Claude, turn off Usage credits (also called extra usage) at claude.ai/settings/usage. Powsy won't call Claude while they are on.",
      "For Gemini, turn off paid credits. Open a terminal (on Windows, press Start, type Terminal and press Enter). Type agy and press Enter. Type /config and press Enter, turn Use AI Credits off, then close the terminal. Powsy won't call Gemini while it is on.",
      "Don't set ANTHROPIC_API_KEY, GEMINI_API_KEY or GOOGLE_API_KEY. Powsy won't start a batch while one is set.",
      "Claude in Chrome: install the extension and sign in, for Hand to Claude.",
      "In AI Engines, press Check again. Test Gemini sends one short prompt to check Gemini works.",
    ]);
    const code = [...document.querySelectorAll("code")];
    expect(code.map((c) => c.textContent)).toEqual(["winget install Gyan.FFmpeg.Essentials", "brew install ffmpeg", "agy", "/config", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    expect(code.every((c) => c.getAttribute("translate") === "no")).toBe(true);
  });

  it.each([
    ["How to use", HowToUseModal],
    ["Setup guide", SetupGuideModal],
  ])("%s shows the app's version once the server has sent it", (_name, Help) => {
    render(<Help onClosed={() => undefined} />);
    expect(screen.queryByText(/Powsy version/)).toBeNull();
    act(() => {
      appStore.setState({ connections: makeReport() });
    });
    expect(screen.getByText("Powsy version 0.0.1")).toBeTruthy();
  });

  it.each([false, true])("Open AI Engines swaps the modals (reduced motion: %s)", (reduced) => {
    vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }));
    vi.useFakeTimers();
    const wait = (): void => {
      act(() => {
        vi.advanceTimersByTime(500);
      });
    };
    render(<App initialTheme="light" />);
    const help = screen.getByRole("button", { name: "Help" });
    fireEvent.click(help);
    fireEvent.click(screen.getByRole("menuitem", { name: "Setup guide" }));
    fireEvent.click(screen.getByRole("button", { name: "Open AI Engines" }));
    wait();
    expect(appStore.getState().openModal).toEqual({ kind: "engines" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "AI Engines" }).hasAttribute("open")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close AI Engines" }));
    wait();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(help);
  });

  it("closing the Setup guide another way does not open AI Engines", () => {
    vi.useFakeTimers();
    render(<App initialTheme="light" />);
    act(() => {
      appStore.getState().setOpenModal({ kind: "setup" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Close Setup guide" }));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(appStore.getState().openModal).toEqual({ kind: "none" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
