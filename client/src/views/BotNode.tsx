import { BOT_REGISTRY, type BotId, type BotState } from "@powsy/shared";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo, type ReactElement } from "react";
import { BotAvatar, CheckIcon, EngineIcon, FailIcon, IdleIcon, WarnIcon, WorkingIcon } from "../icons";
import { PHASE_5_BOTS, STATE_WORD } from "../lib/botWords";

export type BotNodeData = {
  readonly bot: BotId;
  readonly state: BotState;
  readonly badge: string | null;
  readonly onOpen: (bot: BotId) => void;
};

export type BotFlowNode = Node<BotNodeData, "bot">;

export { PHASE_5_BOTS, STATE_WORD };

function StateIcon({ state }: { readonly state: BotState }): ReactElement {
  switch (state) {
    case "working":
      return <WorkingIcon className="icon spin" />;
    case "done":
      return <CheckIcon className="icon icon-ok" />;
    case "warning":
      return <WarnIcon className="icon icon-warn" />;
    case "error":
      return <FailIcon className="icon icon-fail" />;
    case "idle":
      return <IdleIcon className="icon" />;
  }
}

function BotNodeView({ data, sourcePosition = Position.Right, targetPosition = Position.Left }: NodeProps<BotFlowNode>): ReactElement {
  const bot = BOT_REGISTRY[data.bot];
  return (
    <>
      <Handle type="target" position={targetPosition} isConnectable={false} />
      <button
        type="button"
        className={`bot-node bot-node-${data.state}`}
        data-bot={data.bot}
        aria-busy={data.state === "working"}
        aria-haspopup="dialog"
        onClick={() => {
          data.onOpen(data.bot);
        }}
      >
        <span className="bot-node-name">
          <BotAvatar id={data.bot} />
          {bot.name}
        </span>
        <span className="bot-node-state">
          <StateIcon state={data.state} />
          <span>{STATE_WORD[data.state]}</span>
        </span>
        {data.badge !== null && <span className="bot-node-badge">{data.badge}</span>}
        {bot.usesEngine && (
          <span className="bot-node-ai">
            <EngineIcon className="icon" />
            <span>Uses AI</span>
          </span>
        )}
        {PHASE_5_BOTS.has(data.bot) && <span className="bot-node-note">Runs in phase 5. Passes clips through for now.</span>}
        <span className="visually-hidden">Open {bot.name} settings</span>
      </button>
      <Handle type="source" position={sourcePosition} isConnectable={false} />
    </>
  );
}

export const BotNode = memo(BotNodeView);
