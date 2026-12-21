import "@xyflow/react/dist/style.css";
import { BOT_IDS, type BotId } from "@powsy/shared";
import { MarkerType, Position, ReactFlow, type Edge } from "@xyflow/react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { deriveBotStates } from "../lib/botStates";
import { useAppStore } from "../store/useAppStore";
import { BotNode, type BotFlowNode } from "./BotNode";
import { computeLayout, type Side } from "./layout";

const nodeTypes = { bot: BotNode };

const POSITION: Readonly<Record<Side, Position>> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};

function useSizes(): [React.RefObject<HTMLDivElement | null>, { viewport: number; container: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState({ viewport: typeof window === "undefined" ? 1280 : window.innerWidth, container: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const measure = (): void => {
      setSizes((prev) => {
        const next = { viewport: window.innerWidth, container: el.clientWidth };
        return prev.viewport === next.viewport && prev.container === next.container ? prev : next;
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => {
        window.removeEventListener("resize", measure);
      };
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return [ref, sizes];
}

export function CanvasView(): ReactElement {
  const log = useAppStore((s) => s.log);
  const batch = useAppStore((s) => s.batch);
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  const [ref, sizes] = useSizes();

  const states = useMemo(() => deriveBotStates(log, batch), [log, batch]);
  const layout = useMemo(() => computeLayout(sizes.viewport, sizes.container), [sizes]);

  const onOpen = useCallback(
    (bot: BotId) => {
      setOpenModal({ kind: "bot", id: bot });
    },
    [setOpenModal],
  );

  const nodes = useMemo<BotFlowNode[]>(
    () =>
      BOT_IDS.map((id) => {
        const place = layout.places[id];
        return {
          id,
          type: "bot",
          position: { x: place.x, y: place.y },
          width: layout.nodeWidth,
          height: layout.nodeHeight,
          sourcePosition: POSITION[place.source],
          targetPosition: POSITION[place.target],
          data: { bot: id, state: states[id], onOpen },
          draggable: false,
          selectable: false,
          connectable: false,
          focusable: false,
        };
      }),
    [layout, states, onOpen],
  );

  const edges = useMemo<Edge[]>(
    () =>
      BOT_IDS.slice(1).map((id, i) => {
        const from = BOT_IDS[i] ?? "loader";
        return {
          id: `${from}-${id}`,
          source: from,
          target: id,
          type: "smoothstep",
          ...(states[from] === "working" ? { className: "edge-active" } : {}),
          markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: "var(--edge)" },
          focusable: false,
          selectable: false,
        };
      }),
    [states],
  );

  return (
    <section className="card" aria-labelledby="canvas-title">
      <div className="card-head">
        <h2 id="canvas-title">Bots</h2>
        <p className="muted small">Pick a bot to change its settings.</p>
      </div>
      <div ref={ref} className={`canvas canvas-${layout.mode}`} style={{ height: `${String(layout.height + 32)}px` }}>
        {sizes.container > 0 && (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            defaultViewport={{ x: 0, y: 0, zoom: 1 }}
            minZoom={1}
            maxZoom={1}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            panOnDrag={false}
            panOnScroll={false}
            zoomOnScroll={false}
            zoomOnPinch={false}
            zoomOnDoubleClick={false}
            preventScrolling={false}
            disableKeyboardA11y
            aria-label="Bot pipeline, in order"
          />
        )}
      </div>
    </section>
  );
}
