import { TOOLS, type EngineCheck } from "@powsy/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionCard } from "../src/components/ConnectionCard";
import { EnginesModal } from "../src/components/EnginesModal";
import { connectTools } from "../src/store/toolSync";
import { POLL_MS } from "../src/store/polling";
import { appStore } from "../src/store/useAppStore";
import { ENGINE_REPORT, fakeServer, jsonAnswer, makeReport, makeTools, type FakeServer } from "./connectionFixtures";

const HINT = "A window opens. Answer the questions there. Powsy looks again when it closes.";
const NOT_FOUND = "FFmpeg was not found after the install window closed. Try again, or install it from the official page.";
const MISSING = { state: "not-installed", detail: "Claude Code was not found on this computer.", fix: "Install it from the official page, then press Check again." } as const;

let server: FakeServer;
let stopSync: (() => void) | null = null;

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function show(ui: Parameters<typeof render>[0]): Promise<void> {
  stopSync = connectTools(appStore);
  await act(async () => {
    await Promise.all([appStore.getState().loadConnections(), appStore.getState().checkEngines("cached")]);
  });
  render(ui);
  await flush();
}

async function press(name: string): Promise<void> {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
  await flush(1);
}

const ffmpegCheck = (id: "ffmpeg" | "ffprobe", over: Partial<EngineCheck> = {}): EngineCheck => ({
  id,
  label: `${id} is installed`,
  required: true,
  status: "fail",
  detail: `${id} was not found on this computer.`,
  fix: "Install FFmpeg (winget install Gyan.FFmpeg.Essentials), then press Check again.",
  missing: true,
  ...over,
});
const withChecks = (...checks: EngineCheck[]): object => ({ ...ENGINE_REPORT, ready: false, checks });
const installPosts = (): string[] => server.posts().filter((p) => p.startsWith("/api/tools/"));
const reads = (): number => server.calls.filter((c) => c === "GET /api/tools").length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T01:00:00.000Z"));
  window.localStorage.clear();
  server = fakeServer(makeReport());
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => server.fetch(url, init)));
  appStore.setState({ connections: null, connectionErrors: {}, connectionPending: {}, engines: null, enginesError: null, tools: null, toolPending: null, toolErrors: {}, openModal: { kind: "none" } });
});

afterEach(async () => {
  stopSync?.();
  stopSync = null;
  await flush(60_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a card whose tool is not installed", () => {
  it.each([
    ["claude-cli", "Install Claude Code", "/api/tools/claude-code/install"],
    ["antigravity-cli", "Install Antigravity", "/api/tools/antigravity/install"],
  ] as const)("%s has one button that asks for its own tool", async (engine, name, url) => {
    server.report = makeReport(MISSING, MISSING);
    await show(<ConnectionCard engine={engine} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([name]);
    expect(screen.getByText(HINT)).toBeTruthy();
    expect(screen.queryByText(MISSING.fix)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    await press(name);
    expect(installPosts()).toEqual([url]);
  });

  it.each([
    ["claude-cli", TOOLS["claude-code"]],
    ["antigravity-cli", TOOLS.antigravity],
  ] as const)("%s links to the official page when the app can't install it", async (engine, { name, page }) => {
    server.report = makeReport(MISSING, MISSING);
    server.tools = makeTools(false);
    await show(<ConnectionCard engine={engine} />);
    expect(screen.queryByRole("button")).toBeNull();
    const link = screen.getByRole("link", { name: `Open the official ${name} page` });
    expect(link.getAttribute("href")).toBe(page);
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(screen.getByText(MISSING.fix)).toBeTruthy();
  });

  it("shows an install under way, without a way to stop it here, then the sign-in button", async () => {
    server.report = makeReport(MISSING);
    await show(<ConnectionCard engine="claude-cli" />);
    const card = screen.getByRole("region", { name: "Claude" });
    server.tools = makeTools(true, { tool: "claude-code", state: "installing" });
    await press("Install Claude Code");
    expect(within(card).getByText("Installing", { selector: ".connection-label" })).toBeTruthy();
    expect(within(card).getByText("Finish in the window that opened, or close it to stop.")).toBeTruthy();
    expect(within(card).queryByRole("button")).toBeNull();
    expect(within(card).queryByText(MISSING.detail)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Claude" }));

    server.tools = makeTools(true, { tool: "claude-code", state: "checking" });
    await flush(POLL_MS);
    expect(within(card).getByText("Checking", { selector: ".connection-label" })).toBeTruthy();

    server.tools = makeTools();
    server.report = makeReport({ state: "not-signed-in" });
    await flush(POLL_MS);
    expect(within(card).getByRole("button", { name: "Sign in to Claude Code" })).toBeTruthy();
    expect(server.posts()).toEqual(["/api/tools/claude-code/install"]);
  });

  it("asks for the quota when the account turns out to be signed in already", async () => {
    server.report = makeReport(MISSING);
    server.tools = makeTools(true, { tool: "claude-code", state: "installing" });
    await show(<ConnectionCard engine="claude-cli" />);
    server.tools = makeTools();
    server.report = makeReport();
    await flush(POLL_MS);
    expect(server.posts()).toEqual(["/api/connections/refresh"]);
  });

  it("offers the button and the official page after an install that did not work", async () => {
    server.report = makeReport(MISSING);
    server.tools = makeTools(true, { tool: "claude-code", problem: "Claude Code was not found." });
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.getByRole("alert").textContent).toBe("Claude Code was not found.");
    expect(screen.getByRole("button", { name: "Install Claude Code" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the official Claude Code page" })).toBeTruthy();
  });

  it("shows why an install was refused, and what is true now", async () => {
    server.report = makeReport(MISSING);
    await show(<ConnectionCard engine="claude-cli" />);
    const busy = "FFmpeg is already being installed. Finish in its window, or close it, first.";
    server.answers.set("/api/tools/claude-code/install", [() => jsonAnswer(409, { error: busy })]);
    const before = reads();
    await press("Install Claude Code");
    expect(screen.getByRole("alert").textContent).toBe(busy);
    expect(reads()).toBe(before + 1);
    await press("Install Claude Code");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops a refusal once the install that was in the way is over", async () => {
    server.report = makeReport(MISSING);
    await show(<ConnectionCard engine="claude-cli" />);
    const busy = "FFmpeg is already being installed. Finish in its window, or close it, first.";
    server.answers.set("/api/tools/claude-code/install", [() => jsonAnswer(409, { error: busy })]);
    server.tools = makeTools(true, { tool: "ffmpeg", state: "installing" });
    await press("Install Claude Code");
    expect(screen.getByRole("alert").textContent).toBe(busy);
    server.tools = makeTools();
    await flush(POLL_MS);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends one request for two quick presses", async () => {
    server.report = makeReport(MISSING);
    await show(<ConnectionCard engine="claude-cli" />);
    let answer: (res: Response) => void = () => undefined;
    server.answers.set("/api/tools/claude-code/install", [() => new Promise((resolve) => (answer = resolve))]);
    const button = screen.getByRole("button", { name: "Install Claude Code" });
    fireEvent.click(button);
    await flush();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    await flush();
    answer(jsonAnswer(202, makeTools()));
    await flush();
    expect(installPosts()).toHaveLength(1);
  });

  it("does not let an older read undo the answer to the button", async () => {
    server.report = makeReport(MISSING);
    await show(<ConnectionCard engine="claude-cli" />);
    let late: (res: Response) => void = () => undefined;
    server.answers.set("/api/tools", [() => new Promise((resolve) => (late = resolve))]);
    const read = appStore.getState().loadTools();
    server.tools = makeTools(true, { tool: "claude-code", state: "installing" });
    await press("Install Claude Code");
    late(jsonAnswer(200, makeTools()));
    await act(() => read);
    expect(appStore.getState().tools?.tools[0]?.state).toBe("installing");
  });
});

describe("FFmpeg in AI Engines", () => {
  const row = (label: string): HTMLElement => {
    const li = screen.getByText(label).closest("li");
    if (li === null) throw new Error(`No row for ${label}.`);
    return li;
  };

  it("has one button when both programs are missing", async () => {
    server.engines = withChecks(ffmpegCheck("ffmpeg"), ffmpegCheck("ffprobe"));
    await show(<EnginesModal onClosed={() => undefined} />);
    expect(screen.getAllByRole("button", { name: "Install FFmpeg" })).toHaveLength(1);
    expect(within(row("ffmpeg is installed")).getByRole("button", { name: "Install FFmpeg" })).toBeTruthy();
    expect(within(row("ffprobe is installed")).getByText("It comes with FFmpeg.")).toBeTruthy();
    expect(screen.queryByText(/winget install/)).toBeNull();
    await press("Install FFmpeg");
    expect(installPosts()).toEqual(["/api/tools/ffmpeg/install"]);
  });

  it("puts the button at ffprobe when only that is missing", async () => {
    server.engines = withChecks(ffmpegCheck("ffmpeg", { status: "ok", fix: null, missing: undefined }), ffmpegCheck("ffprobe"));
    await show(<EnginesModal onClosed={() => undefined} />);
    expect(within(row("ffprobe is installed")).getByRole("button", { name: "Install FFmpeg" })).toBeTruthy();
  });

  it("has none when FFmpeg is there but doesn't work", async () => {
    server.engines = withChecks(ffmpegCheck("ffmpeg", { detail: "ffmpeg could not be started.", missing: undefined }));
    await show(<EnginesModal onClosed={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Install FFmpeg" })).toBeNull();
    expect(screen.getByText(/winget install/)).toBeTruthy();
  });

  it("shows the command and the official page when the app can't install it", async () => {
    server.engines = withChecks(ffmpegCheck("ffmpeg"), ffmpegCheck("ffprobe"));
    server.tools = makeTools(false);
    await show(<EnginesModal onClosed={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Install FFmpeg" })).toBeNull();
    expect(within(row("ffmpeg is installed")).getByText(/winget install/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Open the official FFmpeg page" })).toHaveLength(1);
  });

  it("follows the install to its end and keeps the keyboard in the row", async () => {
    server.engines = withChecks(ffmpegCheck("ffmpeg"), ffmpegCheck("ffprobe"));
    await show(<EnginesModal onClosed={() => undefined} />);
    server.tools = makeTools(true, { tool: "ffmpeg", state: "installing" });
    await press("Install FFmpeg");
    const status = within(row("ffmpeg is installed")).getByRole("status");
    expect(status.textContent).toBe("Installing FFmpeg. Finish in the window that opened, or close it to stop.");
    expect(row("ffmpeg is installed").contains(document.activeElement)).toBe(true);

    server.tools = makeTools(true, { tool: "ffmpeg", problem: NOT_FOUND });
    await flush(POLL_MS);
    expect(within(row("ffmpeg is installed")).getByRole("alert").textContent).toBe(NOT_FOUND);

    server.tools = makeTools(true, { tool: "ffmpeg", state: "installing" });
    await press("Install FFmpeg");
    server.tools = makeTools();
    server.engines = withChecks(ffmpegCheck("ffmpeg", { status: "ok", fix: null, missing: undefined, detail: "ffmpeg version 9.1" }), ffmpegCheck("ffprobe", { status: "ok", fix: null, missing: undefined }));
    await flush(POLL_MS);
    expect(screen.getByText("ffmpeg version 9.1")).toBeTruthy();
    expect(row("ffmpeg is installed").contains(document.activeElement)).toBe(true);
  });
});

describe("keeping up with an install", () => {
  it("asks every 2 seconds while one is going on, also when another tab started it, and then stops", async () => {
    server.tools = makeTools(true, { tool: "ffmpeg", state: "installing" });
    stopSync = connectTools(appStore);
    await flush();
    await flush(POLL_MS);
    expect(reads()).toBe(2);
    server.tools = makeTools();
    await flush(POLL_MS);
    expect(reads()).toBe(3);
    expect(server.calls).toContain("GET /api/connections");
    expect(server.calls).toContain("GET /api/engines");
    await flush(POLL_MS * 5);
    expect(reads()).toBe(3);
    fireEvent(window, new Event("focus"));
    await flush();
    expect(reads()).toBe(4);
    expect(server.posts()).toEqual([]);
  });
});
