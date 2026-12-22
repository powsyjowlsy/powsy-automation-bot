import type { BatchStage, BatchState, BotId } from "@powsy/shared";
import type { Edge, Node, ReactFlowProps } from "@xyflow/react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appStore } from "../src/store/useAppStore";
import { CanvasView } from "../src/views/CanvasView";
import { finding, makeBatch } from "./batchFixtures";

const flow = vi.hoisted(() => ({ nodes: [] as unknown[], edges: [] as unknown[] }));

// Keeps the real canvas and records what it was given: jsdom cannot measure nodes, so it draws no edges.
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      flow.nodes = props.nodes ?? [];
      flow.edges = props.edges ?? [];
      return createElement(actual.ReactFlow, props);
    },
  };
});

const edges = (): Edge[] => flow.edges as Edge[];
const nodes = (): Node[] => flow.nodes as Node[];
const moving = (): string[] => edges().filter((e) => e.animated === true).map((e) => e.target);
const highlighted = (): string[] => edges().filter((e) => e.className === "edge-active").map((e) => e.target);

const descriptor = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientWidth");

describe("CanvasView", () => {
  beforeAll(() => {
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { get: () => 1000, configurable: true });
  });
  afterAll(() => {
    if (descriptor) Object.defineProperty(window.HTMLElement.prototype, "clientWidth", descriptor);
  });
  beforeEach(() => {
    appStore.setState({ log: [], batch: null, videos: [], openModal: { kind: "none" } });
  });

  it("shows the 7 bots in pipeline order, all idle with no batch", async () => {
    render(<CanvasView />);
    const canvas = await screen.findByLabelText("Bot pipeline, in order");
    const buttons = within(canvas).getAllByRole("button");
    expect(buttons.map((b) => b.querySelector(".bot-node-name")?.textContent)).toEqual([
      "Loader",
      "Video Editor",
      "RVS Revise",
      "SEO Caption",
      "Scheduler",
      "Bot Manager",
      "Posting",
    ]);
    expect(buttons.every((b) => b.textContent.includes("Idle"))).toBe(true);
    const usesAi = buttons.filter((b) => b.textContent.includes("Uses AI")).map((b) => b.querySelector(".bot-node-name")?.textContent);
    expect(usesAi).toEqual(["RVS Revise", "SEO Caption"]);
    const phase5 = buttons.filter((b) => b.textContent.includes("phase 5")).map((b) => b.querySelector(".bot-node-name")?.textContent);
    expect(phase5).toEqual(["Video Editor", "RVS Revise"]);
  });

  it("shows live states from the current batch's events", async () => {
    appStore.setState({
      batch: {
        id: "b1",
        state: "running",
        stage: "seo",
        executionMode: "run-all",
        affiliateMode: false,
        videoIds: ["v1"],
        cliCallsUsed: 1,
        cliCallsBudget: 40,
        audit: null,
        note: null,
        createdAt: "2026-12-21T10:00:00.000Z",
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
      log: [
        { id: 1, at: "2026-12-21T10:00:01.000Z", bot: "loader", kind: "done", level: "info", message: "ok", videoId: "v1" },
        { id: 2, at: "2026-12-21T10:00:02.000Z", bot: "seo", kind: "started", level: "info", message: "go", videoId: "v1" },
      ],
    });
    render(<CanvasView />);
    expect((await screen.findByRole("button", { name: /Loader/ })).textContent).toContain("Done");
    expect(screen.getByRole("button", { name: /SEO Caption/ }).textContent).toContain("Working");
  });

  it("opens the bot's settings with Enter", async () => {
    const user = userEvent.setup();
    render(<CanvasView />);
    const posting = await screen.findByRole("button", { name: /Posting/ });
    posting.focus();
    await user.keyboard("{Enter}");
    expect(appStore.getState().openModal).toEqual({ kind: "bot", id: "posting" });
  });

  it("marks each node with its bot and puts the bot's cube before the name", async () => {
    render(<CanvasView />);
    const posting = await screen.findByRole("button", { name: /Posting/ });
    expect(posting.getAttribute("data-bot")).toBe("posting");
    expect(posting.querySelector(".bot-node-name > .bot-avatar-posting")).not.toBeNull();
  });

  it("shows badges inside the node buttons, and none without a batch", async () => {
    render(<CanvasView />);
    await screen.findByLabelText("Bot pipeline, in order");
    expect(document.querySelector(".bot-node-badge")).toBeNull();

    act(() => {
      appStore.setState({
        batch: makeBatch({
          state: "done",
          stage: "finished",
          audit: { batchId: "b1", at: "2026-12-21T10:02:00.000Z", ok: true, findings: [finding("warning", "long")], cliCallsUsed: 1, cliCallsBudget: 40 },
        }),
      });
    });
    expect(screen.getByRole("button", { name: /Bot Manager.*1 warning/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Posting.*Ready to hand over/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Video Editor/ }).querySelector(".bot-node-badge")).toBeNull();
  });

  it.each<[BatchStage, BotId[]]>([
    ["loader", []],
    ["seo", ["seo"]],
    ["scheduler", ["scheduler"]],
    ["manager", ["manager"]],
    ["finished", []],
  ])("moves only the edge into the running stage (%s)", async (stage, expected) => {
    appStore.setState({ batch: makeBatch({ stage }) });
    render(<CanvasView />);
    await screen.findByLabelText("Bot pipeline, in order");
    expect(edges()).toHaveLength(6);
    expect(moving()).toEqual(expected);
    expect(highlighted()).toEqual([]);
  });

  it.each<BatchState>(["waiting", "done", "failed"])("moves no edge when the batch is %s", async (state) => {
    appStore.setState({ batch: makeBatch({ state, stage: "seo" }) });
    render(<CanvasView />);
    await screen.findByLabelText("Bot pipeline, in order");
    expect(moving()).toEqual([]);
    expect(highlighted()).toEqual([]);
  });

  it("keeps the same nodes and edges when a log line changes no bot's state", async () => {
    appStore.setState({ batch: makeBatch() });
    render(<CanvasView />);
    await screen.findByLabelText("Bot pipeline, in order");
    const before = { nodes: nodes(), edges: edges() };
    act(() => {
      appStore.setState({ log: [{ id: 1, at: "2026-12-21T10:00:01.000Z", bot: "seo", kind: "note", level: "info", message: "saved", videoId: null }] });
    });
    expect(nodes()).toBe(before.nodes);
    expect(edges()).toBe(before.edges);
  });

  describe("with reduced motion", () => {
    beforeEach(() => {
      vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("highlights the edge into the running stage without moving it", async () => {
      appStore.setState({ batch: makeBatch({ stage: "seo" }) });
      render(<CanvasView />);
      await screen.findByLabelText("Bot pipeline, in order");
      expect(highlighted()).toEqual(["seo"]);
      expect(moving()).toEqual([]);
    });
  });
});
