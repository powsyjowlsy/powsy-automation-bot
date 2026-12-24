import type { ConnectionState, Hold } from "@powsy/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionCard } from "../src/components/ConnectionCard";
import { EnginesModal } from "../src/components/EnginesModal";
import { EngineStatusButton } from "../src/components/EngineStatusButton";
import { HoldBanner } from "../src/components/HoldBanner";
import { connectConnections, POLL_MS } from "../src/store/connectionSync";
import { appStore } from "../src/store/useAppStore";
import { fakeServer, jsonAnswer, makeReport, type FakeServer } from "./connectionFixtures";

const CLAUDE_WARNING =
  "This signs Powsy out of Claude. Claude Code elsewhere on this computer stays signed in. If a batch is running, Powsy finishes the current step, then waits.";
const GEMINI_WARNING =
  "This also signs out the Antigravity app and its editor extensions on this computer. If a batch is running, Powsy finishes the current step, then waits.";
const OWN_SIGN_IN = "Powsy now keeps its own Claude sign-in, so please sign in once here. Your normal Claude Code sign-in is not changed.";
const held = (engine: Hold["engine"], reason: Hold["reason"] = "sign-in-lost"): Hold => ({ engine, reason, at: "2026-12-24T01:00:00.000Z" });

let server: FakeServer;
let stopSync: (() => void) | null = null;
let hidden = false;

/** Lets requests and their answers run, without moving the clock much. */
async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function show(ui: Parameters<typeof render>[0]): Promise<ReturnType<typeof render>> {
  await act(async () => {
    await appStore.getState().loadConnections();
  });
  return render(ui);
}

async function press(name: string | RegExp): Promise<void> {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
  await flush(1);
}

function sync(): void {
  stopSync = connectConnections(appStore);
}

const claudeCard = (): HTMLElement => screen.getByRole("region", { name: "Claude" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T01:00:00.000Z"));
  window.localStorage.clear();
  hidden = false;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (hidden ? "hidden" : "visible"));
  server = fakeServer(makeReport());
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => server.fetch(url, init)));
  appStore.setState({
    connections: null,
    connectionsError: null,
    connectionsRefreshing: false,
    connectionPending: {},
    connectionErrors: {},
    holdPending: false,
    holdError: null,
    engines: null,
    openModal: { kind: "none" },
  });
});

afterEach(async () => {
  stopSync?.();
  stopSync = null;
  await flush(60_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("states and buttons", () => {
  const cases: [ConnectionState, string, string[]][] = [
    ["not-installed", "Not installed", ["How to install"]],
    ["not-signed-in", "Not signed in", ["Sign in to Claude Code"]],
    ["signing-in", "Signing in. Finish in the window that opened.", ["Cancel"]],
    ["waiting-to-disconnect", "Waiting for the current step to finish", []],
    ["disconnecting", "Signing out", []],
    ["connected", "Connected", ["Disconnect", "Switch account"]],
    ["wrong-account", "Connected the wrong way", ["Switch account"]],
    ["unknown", "Couldn't check", ["Check again"]],
    ["checking", "Checking", []],
  ];

  it.each(cases)("%s", async (state, label, buttons) => {
    server.report = makeReport({ state, detail: "Some detail." });
    await show(<ConnectionCard engine="claude-cli" />);
    const card = claudeCard();
    expect(within(card).getByText(label, { selector: ".connection-label" })).toBeTruthy();
    expect(within(card).queryAllByRole("button").map((b) => b.textContent)).toEqual(buttons);
  });

  it("names Antigravity on the Gemini sign-in button, and shows the fix", async () => {
    server.report = makeReport({}, { state: "not-signed-in", detail: "Gemini is not signed in.", fix: "Do this." });
    await show(<ConnectionCard engine="antigravity-cli" />);
    expect(screen.getByRole("button", { name: "Sign in to Antigravity" })).toBeTruthy();
    expect(screen.getByText("Do this.")).toBeTruthy();
  });

  it("opens the setup guide from How to install", async () => {
    server.report = makeReport({ state: "not-installed" });
    await show(<ConnectionCard engine="claude-cli" />);
    await press("How to install");
    expect(appStore.getState().openModal).toEqual({ kind: "setup" });
  });

  it.each([
    ["Sign in to Claude Code", "not-signed-in", "/api/connections/claude-cli/sign-in"],
    ["Cancel", "signing-in", "/api/connections/claude-cli/cancel"],
    ["Check again", "unknown", "/api/connections/refresh"],
  ] as const)("%s sends one request", async (name, state, url) => {
    server.report = makeReport({ state });
    await show(<ConnectionCard engine="claude-cli" />);
    await press(name);
    expect(server.posts()).toEqual([url]);
  });

  it("says why Claude needs a sign-in here, until it was connected once", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.getByText(OWN_SIGN_IN)).toBeTruthy();
    server.report = makeReport();
    await act(async () => {
      await appStore.getState().loadConnections();
    });
    server.report = makeReport({ state: "not-signed-in" });
    await act(async () => {
      await appStore.getState().loadConnections();
    });
    expect(screen.queryByText(OWN_SIGN_IN)).toBeNull();
  });
});

describe("the warning before signing out", () => {
  it.each([
    ["claude-cli", "Disconnect", "Yes, disconnect", CLAUDE_WARNING, "/api/connections/claude-cli/disconnect"],
    ["claude-cli", "Switch account", "Yes, switch account", CLAUDE_WARNING, "/api/connections/claude-cli/switch"],
    ["antigravity-cli", "Disconnect", "Yes, disconnect", GEMINI_WARNING, "/api/connections/antigravity-cli/disconnect"],
    ["antigravity-cli", "Switch account", "Yes, switch account", GEMINI_WARNING, "/api/connections/antigravity-cli/switch"],
  ] as const)("%s: %s sends nothing until the second button, however long it takes", async (engine, first, second, words, url) => {
    await show(<ConnectionCard engine={engine} />);
    await press(first);
    expect(screen.getByText(words)).toBeTruthy();
    const safe = screen.getByRole("button", { name: "Go back" });
    expect(document.activeElement).toBe(safe);
    await flush(60_000);
    expect(server.posts()).toEqual([]);
    await press(second);
    expect(server.posts()).toEqual([url]);
  });

  it("Go back closes it, sends nothing and returns focus to the button", async () => {
    await show(<ConnectionCard engine="claude-cli" />);
    await press("Disconnect");
    await press("Go back");
    expect(screen.queryByText(CLAUDE_WARNING)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Disconnect" }));
    expect(server.posts()).toEqual([]);
  });

  it("closes itself when the account changes in another tab", async () => {
    await show(<ConnectionCard engine="claude-cli" />);
    await press("Disconnect");
    server.report = makeReport({ state: "not-signed-in" });
    await act(async () => {
      await appStore.getState().loadConnections();
    });
    expect(screen.queryByText(CLAUDE_WARNING)).toBeNull();
  });
});

describe("a refused action", () => {
  it("shows the server's 409 words in the card, and reads the report again", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    await show(<ConnectionCard engine="claude-cli" />);
    server.answers.set("/api/connections/claude-cli/sign-in", [() => jsonAnswer(409, { error: "A Gemini sign-in is open. Finish it or press Cancel first." })]);
    const reads = server.calls.filter((c) => c === "GET /api/connections").length;
    await press("Sign in to Claude Code");
    expect(within(claudeCard()).getByRole("alert").textContent).toContain("A Gemini sign-in is open.");
    expect(server.calls.filter((c) => c === "GET /api/connections").length).toBe(reads + 1);
    await press("Sign in to Claude Code");
    expect(within(claudeCard()).queryByRole("alert")).toBeNull();
  });

  it("takes the words away once an account's state changes, because they are no longer true", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    await show(<ConnectionCard engine="claude-cli" />);
    server.answers.set("/api/connections/claude-cli/sign-in", [() => jsonAnswer(409, { error: "A Claude sign-in is open. Finish it or press Cancel first." })]);
    server.report = makeReport({ state: "signing-in" });
    await press("Sign in to Claude Code");
    const reload = (): Promise<void> => act(() => appStore.getState().loadConnections());
    await reload();
    expect(within(claudeCard()).getByRole("alert").textContent).toContain("A Claude sign-in is open.");
    server.report = makeReport();
    await reload();
    expect(within(claudeCard()).queryByRole("alert")).toBeNull();
  });
});

describe("focus and announcements", () => {
  it("moves focus to the card's heading when the pressed button goes away, and announces each state", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    sync();
    await show(<ConnectionCard engine="claude-cli" />);
    const said = (): string => within(claudeCard()).getByRole("status").textContent;
    server.report = makeReport({ state: "signing-in" });
    await press("Sign in to Claude Code");
    const heading = screen.getByRole("heading", { name: "Claude" });
    expect(document.activeElement).toBe(heading);
    expect(said()).toBe("Claude: Signing in. Finish in the window that opened.");

    screen.getByRole("button", { name: "Cancel" }).focus();
    server.report = makeReport();
    await flush(POLL_MS);
    expect(said()).toBe("Claude: Connected");
    expect(document.activeElement).toBe(heading);
  });

  it("leaves focus alone when the user is somewhere else", async () => {
    server.report = makeReport({ state: "signing-in" });
    await show(
      <>
        <button type="button">Elsewhere</button>
        <ConnectionCard engine="claude-cli" />
      </>,
    );
    screen.getByRole("button", { name: "Cancel" }).focus();
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    server.report = makeReport();
    await act(async () => {
      await appStore.getState().loadConnections();
    });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Elsewhere" }));
  });
});

describe("quota and the sign-in's end", () => {
  const rows = [
    { name: "Current session", window: "5 hours", remaining: 0.426, resetsAt: "2026-12-24T05:00:00.000Z" },
    { name: "All models", window: "", remaining: 0, resetsAt: null },
  ];

  it.each(["claude-cli", "antigravity-cli"] as const)("shows name, percent left, a bar and the reset time (%s)", async (engine) => {
    server.report = makeReport({ quota: rows }, { quota: rows });
    const view = await show(<ConnectionCard engine={engine} />);
    const items = within(screen.getByRole("list", { name: /quota/ })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Current session (5 hours)43% leftResets Dec 24, 2026, 1:00 PM (Manila time)", "All models0% left"]);
    const bars = view.container.querySelectorAll<HTMLElement>(".progress-fill");
    expect([...bars].map((b) => b.style.transform)).toEqual(["scaleX(0.426)", "scaleX(0)"]);
  });

  it("says when Claude reports none, with the link", async () => {
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.getByText("Claude doesn't report this here.")).toBeTruthy();
    const link = screen.getByRole("link", { name: "See your Claude usage" });
    expect(link.getAttribute("href")).toBe("https://claude.ai/settings/usage");
    expect(link.getAttribute("rel")).toBe("noreferrer");
  });

  it("says nothing when Gemini reports none, or when Claude is not connected", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    await show(
      <>
        <ConnectionCard engine="claude-cli" />
        <ConnectionCard engine="antigravity-cli" />
      </>,
    );
    expect(screen.queryByText("Claude doesn't report this here.")).toBeNull();
    expect(screen.queryByRole("list", { name: /quota/ })).toBeNull();
  });

  it("shows why Claude stays off while usage credits are on, with the way to turn them off", async () => {
    server.report = makeReport({
      detail: "Signed in, but Claude stays off for now. Usage credits (also called extra usage) are on in Claude, so work past your plan's limits costs extra.",
      fix: 'Turn off "Usage credits" in Claude under Settings > Usage, at https://claude.ai/settings/usage, then press Check again.',
      quota: rows,
    });
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.getByText(/^Signed in, but Claude stays off for now\./)).toBeTruthy();
    expect(screen.getByText(/^Turn off "Usage credits"/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open Claude's usage settings" });
    expect(link.getAttribute("href")).toBe("https://claude.ai/settings/usage");
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(claudeCard().querySelector(".connection-state .icon-warn")).not.toBeNull();
    expect(claudeCard().querySelector(".connection-state .icon-ok")).toBeNull();
  });

  it("has one link to the same page, not two", async () => {
    server.report = makeReport({ fix: 'To use only your plan, make sure that "Usage credits" is off in Claude under Settings > Usage, at https://claude.ai/settings/usage.', quota: null });
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["See your Claude usage"]);
  });

  it("shows no link to the usage settings when nothing is wrong", async () => {
    server.report = makeReport({ quota: rows });
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(claudeCard().querySelector(".connection-state .icon-ok")).not.toBeNull();
  });

  it.each([
    ["within 3 days", "2026-12-26T01:00:00.000Z", true],
    ["further away", "2027-01-24T01:00:00.000Z", false],
    ["not reported", null, false],
  ])("shows the end of the sign-in only %s", async (_name, signInEndsAt, shown) => {
    server.report = makeReport({ signInEndsAt });
    await show(<ConnectionCard engine="claude-cli" />);
    expect(screen.queryByText(/Your Claude sign-in ends on/) !== null).toBe(shown);
  });
});

describe("keeping up with the server", () => {
  const reads = (): number => server.calls.filter((c) => c === "GET /api/connections").length;

  it.each(["checking", "signing-in", "waiting-to-disconnect", "disconnecting"] as const)("asks every 2 seconds while %s, and stops when it settles", async (state) => {
    server.report = makeReport({ state });
    sync();
    await flush();
    expect(reads()).toBe(1);
    await flush(POLL_MS);
    await flush(POLL_MS);
    expect(reads()).toBe(3);
    server.report = makeReport({ state: "not-signed-in" });
    await flush(POLL_MS);
    expect(reads()).toBe(4);
    await flush(POLL_MS * 5);
    expect(reads()).toBe(4);
    expect(server.calls).toContain("GET /api/engines");
    expect(server.posts()).toEqual([]);
  });

  it("stops when the page is hidden, and asks at once when it is back", async () => {
    server.report = makeReport({ state: "signing-in" });
    sync();
    await flush();
    hidden = true;
    fireEvent(document, new Event("visibilitychange"));
    await flush(POLL_MS * 5);
    expect(reads()).toBe(1);
    hidden = false;
    fireEvent(document, new Event("visibilitychange"));
    await flush();
    expect(reads()).toBe(2);
    await flush(POLL_MS);
    expect(reads()).toBe(3);
  });

  it("asks once when the person turns to this window, because another one may have changed something", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    sync();
    await flush();
    server.report = makeReport({ state: "signing-in" });
    fireEvent(window, new Event("focus"));
    await flush();
    expect(reads()).toBe(2);
    expect(appStore.getState().connections?.connections[0]?.state).toBe("signing-in");
    server.report = makeReport({ state: "not-signed-in" });
    await flush(POLL_MS);
    await flush(POLL_MS * 5);
    expect(reads()).toBe(3);
  });

  it("does not ask twice when a tab comes back into sight and gets the focus", async () => {
    hidden = true;
    sync();
    await flush();
    hidden = false;
    fireEvent(document, new Event("visibilitychange"));
    fireEvent(window, new Event("focus"));
    await flush();
    expect(reads()).toBe(2);
  });

  it("stops for good when it is stopped", async () => {
    server.report = makeReport({ state: "signing-in" });
    sync();
    await flush();
    stopSync?.();
    fireEvent(window, new Event("focus"));
    await flush(POLL_MS * 5);
    expect(reads()).toBe(1);
  });

  it("goes on asking after a read that failed", async () => {
    server.report = makeReport({ state: "signing-in" });
    sync();
    await flush();
    server.answers.set("/api/connections", [() => jsonAnswer(500, { error: "No." })]);
    await flush(POLL_MS);
    await flush(POLL_MS);
    expect(reads()).toBe(3);
  });

  it("asks for the quota once a sign-in ends connected", async () => {
    server.report = makeReport({ state: "signing-in" });
    sync();
    await flush();
    server.report = makeReport();
    await flush(POLL_MS);
    expect(server.posts()).toEqual(["/api/connections/refresh"]);
  });

  it.each([
    ["a cancelled sign-in", "signing-in", "not-signed-in"],
    ["a sign-out that didn't work", "disconnecting", "connected"],
  ] as const)("keeps the words about %s", async (_name, from, to) => {
    server.report = makeReport({ state: from });
    sync();
    await flush();
    server.report = makeReport({ state: to });
    await flush(POLL_MS);
    expect(server.posts()).toEqual([]);
  });

  it("checks the accounts again when a sign-in is lost, once per hold", async () => {
    sync();
    await flush();
    server.report = makeReport({}, {}, held("claude-cli"));
    await act(async () => {
      await appStore.getState().loadConnections();
      await appStore.getState().loadConnections();
    });
    await flush();
    // The quota is only asked for when somebody looks at it.
    expect(server.posts()).toEqual(["/api/engines/check"]);
    // What the check found is read, also when the server's own report didn't change by itself.
    expect(reads()).toBe(4);
  });

  it("checks again when work is paused for usage credits, but not when the user asked to sign out", async () => {
    sync();
    await flush();
    server.report = makeReport({}, {}, held("claude-cli", "disconnect"));
    await act(() => appStore.getState().loadConnections());
    await flush();
    expect(server.posts()).toEqual([]);
    server.report = makeReport({}, {}, { ...held("claude-cli", "extra-usage"), at: "2026-12-24T01:05:00.000Z" });
    await act(() => appStore.getState().loadConnections());
    await flush();
    expect(server.posts()).toEqual(["/api/engines/check"]);
  });

  it("does not let an older read undo what a button press answered", async () => {
    server.report = makeReport({ state: "not-signed-in" });
    let answer: (r: Response) => void = () => undefined;
    server.answers.set("/api/connections", [() => new Promise<Response>((resolve) => (answer = resolve))]);
    const slow = appStore.getState().loadConnections();
    server.report = makeReport({ state: "signing-in" });
    await act(async () => {
      await appStore.getState().changeConnection("claude-cli", "sign-in");
      answer(jsonAnswer(200, makeReport({ state: "not-signed-in" })));
      await slow;
    });
    expect(appStore.getState().connections?.connections[0]?.state).toBe("signing-in");
  });
});

describe("the pause banner", () => {
  it("is empty without a hold", async () => {
    await show(<HoldBanner />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("tells that work is paused for Claude, and resumes", async () => {
    server.report = makeReport({ state: "not-signed-in" }, {}, held("claude-cli"));
    await show(<HoldBanner />);
    expect(screen.getAllByText("Work is paused because Claude was signed out. Your videos are safe.").length).toBeGreaterThan(0);
    expect(screen.getByRole("status").textContent).toContain("Work is paused");
    expect(screen.queryByRole("button", { name: "Go on without Gemini" })).toBeNull();
    server.report = makeReport();
    await press("Resume");
    expect(server.posts()).toEqual(["/api/hold/release"]);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Work goes on.");
    expect(document.activeElement).toBe(screen.getByRole("status").parentElement);
  });

  it.each([
    ["claude-cli", "Claude"],
    ["antigravity-cli", "Gemini"],
  ] as const)("does not say that %s was signed out when the user asked for it, because that can have failed", async (engine, name) => {
    server.report = makeReport({}, {}, held(engine, "disconnect"));
    await show(<HoldBanner />);
    expect(screen.getAllByText(`Work is paused because you asked to sign out of ${name}. Your videos are safe.`).length).toBeGreaterThan(0);
  });

  it("says that usage credits are on, and what to do before Resume", async () => {
    server.report = makeReport({}, {}, held("claude-cli", "extra-usage"));
    await show(<HoldBanner />);
    const words = "Work is paused because usage credits (extra usage) are on in Claude. Your videos are safe. Turn them off in Claude under Settings > Usage, then press Resume.";
    expect(screen.getAllByText(words).length).toBeGreaterThan(0);
    expect(screen.getByRole("status").textContent).toBe(words);
    expect(screen.queryByRole("button", { name: "Go on without Gemini" })).toBeNull();
  });

  it("takes the reason why Resume was refused away once the account is back", async () => {
    server.report = makeReport({ state: "not-signed-in" }, {}, held("claude-cli"));
    await show(<HoldBanner />);
    server.answers.set("/api/hold/release", [() => jsonAnswer(409, { error: "Claude is not signed in." })]);
    await press("Resume");
    expect(screen.getByRole("alert").textContent).toContain("Claude is not signed in.");
    server.report = makeReport({}, {}, held("claude-cli"));
    await act(() => appStore.getState().loadConnections());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Resume" })).not.toBeNull();
  });

  it.each([
    ["not-signed-in", true],
    ["connected", false],
  ] as const)("offers Go on without Gemini while Gemini is %s: %s", async (state, shown) => {
    server.report = makeReport({}, { state }, held("antigravity-cli"));
    await show(<HoldBanner />);
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Go on without Gemini" }) !== null).toBe(shown);
    if (shown) {
      await press("Go on without Gemini");
      expect(server.posts()).toEqual(["/api/hold/release"]);
    }
  });

  it("shows a refusal inline", async () => {
    server.report = makeReport({}, {}, held("claude-cli"));
    await show(<HoldBanner />);
    server.answers.set("/api/hold/release", [() => jsonAnswer(409, { error: "Claude isn't ready, so work stays paused." })]);
    await press("Resume");
    expect(screen.getByRole("alert").textContent).toContain("Claude isn't ready");
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  it("changes the top bar button to Work paused", async () => {
    server.report = makeReport({}, {}, held("claude-cli", "disconnect"));
    await show(<EngineStatusButton />);
    expect(screen.getByRole("button", { name: "Work paused" })).toBeTruthy();
  });
});

describe("AI Engines", () => {
  it("asks the accounts again on opening, with a card for each above the check list", async () => {
    await show(<EnginesModal onClosed={() => undefined} />);
    await flush(1);
    expect(server.posts()).toEqual(["/api/connections/refresh"]);
    expect(screen.getAllByRole("region").map((r) => within(r).getByRole("heading").textContent)).toEqual(["Claude", "Gemini"]);
  });
});
