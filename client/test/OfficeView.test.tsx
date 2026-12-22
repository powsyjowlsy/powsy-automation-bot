import type { PipelineEvent } from "@powsy/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clampBubble, separateBubble } from "../src/office/OfficeBubbles";
import { OfficeView } from "../src/office/OfficeView";
import { appStore } from "../src/store/useAppStore";
import { makeBatch } from "./batchFixtures";
import { FakeContext } from "./fakeCanvas";

const event = (id: number, bot: PipelineEvent["bot"], kind: PipelineEvent["kind"]): PipelineEvent => ({
  id,
  at: "2026-12-21T10:00:01.000Z",
  bot,
  kind,
  level: "info",
  message: "x",
  videoId: null,
});

beforeEach(() => {
  appStore.setState({ log: [], batch: null, logStatus: "live", dragActive: false, openModal: { kind: "none" } });
});

describe("clampBubble", () => {
  const stage = { width: 480, height: 300 };
  const size = { width: 100, height: 30 };

  it("sits centred above the anchor when there is room", () => {
    expect(clampBubble({ x: 200, y: 100 }, size, stage)).toEqual({ x: 150, y: 70, tail: 50 });
  });

  it("shifts inwards at the left edge and keeps the tail on the bot", () => {
    expect(clampBubble({ x: 30, y: 100 }, size, stage)).toEqual({ x: 4, y: 70, tail: 26 });
  });

  it("shifts inwards at the right edge", () => {
    expect(clampBubble({ x: 460, y: 100 }, size, stage)).toEqual({ x: 376, y: 70, tail: 84 });
  });

  it("stays inside the top edge", () => {
    expect(clampBubble({ x: 200, y: 10 }, size, stage).y).toBe(4);
  });

  it("starts at the margin in a stage narrower than the bubble", () => {
    expect(clampBubble({ x: 40, y: 100 }, size, { width: 80, height: 50 })).toMatchObject({ x: 4, tail: 36 });
  });
});

describe("separateBubble", () => {
  const stage = { width: 480, height: 300 };
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 30 });

  it("leaves a bubble alone when it covers nothing", () => {
    expect(separateBubble(box(100, 100), [box(250, 100)], stage)).toBe(100);
  });

  it("moves a bubble above the one it would cover", () => {
    expect(separateBubble(box(100, 100), [box(150, 110)], stage)).toBe(72);
  });

  it("keeps moving up past a second bubble in the way", () => {
    expect(separateBubble(box(100, 100), [box(150, 110), box(60, 60)], stage)).toBe(22);
  });

  it("goes below when there is no room above", () => {
    expect(separateBubble(box(100, 10), [box(150, 20)], stage)).toBe(58);
  });

  it("stays where it was when there is no room at all", () => {
    expect(separateBubble(box(100, 10), [box(150, 12)], { width: 480, height: 50 })).toBe(10);
  });
});

describe("OfficeView without a 2D context", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows only the note and the list", () => {
    const { container } = render(<OfficeView />);
    expect(screen.getByRole("heading", { name: "Office" })).toBeTruthy();
    expect(screen.getByText("The office picture can't be drawn in this browser.")).toBeTruthy();
    expect(container.querySelector("canvas, .office-bot-button, .office-banner")).toBeNull();
    const list = screen.getByRole("list");
    expect(list.classList.contains("office-list-always")).toBe(true);
    expect(within(list).getAllByRole("button")).toHaveLength(7);
    expect(screen.getAllByText("runs in phase 5")).toHaveLength(2);
  });

  it("opens a bot's settings from its row", async () => {
    const user = userEvent.setup();
    render(<OfficeView />);
    await user.click(screen.getByRole("button", { name: /^SEO Caption/ }));
    expect(appStore.getState().openModal).toEqual({ kind: "bot", id: "seo" });
  });

  it("labels a failed Scheduler", () => {
    appStore.setState({ batch: makeBatch(), log: [event(1, "scheduler", "failed")] });
    render(<OfficeView />);
    expect(screen.getByRole("button", { name: "Scheduler, Error. Open Scheduler settings" }).textContent).toContain("Error");
  });
});

describe("OfficeView drawing", () => {
  const width = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientWidth");
  const frames = new Map<number, () => void>();
  let handle = 0;
  let requests = 0;
  let now = 0;

  const refresh = (): void => {
    act(() => {
      now += 16;
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
    });
  };
  const drawn = (container: HTMLElement): number => Number(container.querySelector("canvas")?.dataset["frames"]);
  const place = (container: HTMLElement, id: string): string => container.querySelector<HTMLElement>(`.office-bot-button[data-bot="${id}"]`)?.style.transform ?? "";

  function reduceMotion(): void {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  }

  beforeAll(() => {
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { get: () => 1000, configurable: true });
  });
  afterAll(() => {
    if (width) Object.defineProperty(window.HTMLElement.prototype, "clientWidth", width);
    else Reflect.deleteProperty(window.HTMLElement.prototype, "clientWidth");
  });

  beforeEach(() => {
    frames.clear();
    requests = 0;
    now = Date.parse("2026-12-21T10:00:00.000Z");
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fake = (): unknown => new FakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(fake as HTMLCanvasElement["getContext"]);
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      requests += 1;
      handle += 1;
      frames.set(handle, callback);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sizes the stage to a whole multiple of the scene", () => {
    const { container } = render(<OfficeView />);
    const stage = container.querySelector<HTMLElement>(".office-stage");
    expect(stage?.style.width).toBe("960px");
    expect(stage?.style.height).toBe("600px");
    expect(container.querySelector("canvas")?.style.width).toBe("960px");
    expect(screen.queryByText(/can't be drawn/)).toBeNull();
  });

  it("counts frames and stops the loop on unmount", () => {
    const { container, unmount } = render(<OfficeView />);
    const first = drawn(container);
    refresh();
    refresh();
    expect(drawn(container)).toBe(first + 2);
    unmount();
    expect(frames.size).toBe(0);
  });

  it("brings a state change to the bubbles on the next frame", () => {
    const { container } = render(<OfficeView />);
    expect(container.querySelector(".office-bubble")).toBeNull();
    act(() => {
      appStore.setState({ batch: makeBatch(), log: [event(1, "seo", "started")] });
    });
    refresh();
    const bubble = container.querySelector<HTMLElement>('.office-bubble[data-bot="seo"]');
    expect(bubble?.dataset["kind"]).toBe("think");
    expect(bubble?.textContent).toBe("...");
    expect(bubble?.style.transform).toMatch(/^translate\(/);
  });

  it("shows the paused banner only while the log is not live", () => {
    appStore.setState({ logStatus: "reconnecting" });
    render(<OfficeView />);
    expect(screen.getByRole("status").textContent).toBe("Live updates paused. Reconnecting.");
    act(() => {
      appStore.setState({ logStatus: "live" });
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks for no frames with reduced motion and draws once per change", () => {
    reduceMotion();
    const { container } = render(<OfficeView />);
    expect(requests).toBe(0);
    const first = drawn(container);
    expect(first).toBe(1);
    act(() => {
      appStore.setState({ batch: makeBatch(), log: [event(1, "scheduler", "failed")] });
    });
    expect(drawn(container)).toBe(first + 1);
    expect(container.querySelector<HTMLElement>('.office-bubble[data-bot="scheduler"]')?.style.transform).toMatch(/^translate\(/);
    // A new log line that changes no state draws nothing.
    act(() => {
      appStore.setState({ log: [event(1, "scheduler", "failed"), event(2, "system", "note")] });
    });
    expect(drawn(container)).toBe(first + 1);
    expect(requests).toBe(0);
  });

  it("keeps the Loader in place during a drag with reduced motion", () => {
    reduceMotion();
    const { container } = render(<OfficeView />);
    const before = place(container, "loader");
    expect(before).toMatch(/^translate\(/);
    act(() => {
      appStore.getState().setDragActive(true);
    });
    act(() => {
      appStore.setState({ batch: makeBatch(), log: [event(1, "seo", "started")] });
    });
    expect(place(container, "loader")).toBe(before);
    expect(place(container, "seo")).not.toBe("");
  });
});
