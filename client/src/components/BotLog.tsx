import { BOT_IDS, BOT_REGISTRY, type LogSource, type PipelineEvent } from "@powsy/shared";
import { useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { BotAvatar, CheckIcon, FailIcon, WarnIcon, WorkingIcon } from "../icons";
import { deriveBotStates } from "../lib/botStates";
import { formatClock } from "../lib/format";
import { managerStatus, type ManagerStatus } from "../lib/managerStatus";
import { useAppStore, type LogStatus } from "../store/useAppStore";

const SOURCES: readonly LogSource[] = [...BOT_IDS, "system"];

export function sourceName(source: LogSource): string {
  return source === "system" ? "System" : BOT_REGISTRY[source].name;
}

const STATUS: Record<LogStatus, { text: string; icon: ReactElement }> = {
  connecting: { text: "Connecting", icon: <WorkingIcon className="icon" /> },
  live: { text: "Live", icon: <CheckIcon className="icon icon-ok" /> },
  reconnecting: { text: "Reconnecting", icon: <WarnIcon className="icon icon-warn" /> },
};

const LEVEL_ICON: Record<ManagerStatus["level"], ReactElement> = {
  ok: <CheckIcon className="icon icon-ok" />,
  warning: <WarnIcon className="icon icon-warn" />,
  error: <FailIcon className="icon icon-fail" />,
};

/** Shows the lines whose source is on; every line when none is. */
export function filterLog(log: readonly PipelineEvent[], on: ReadonlySet<LogSource>): readonly PipelineEvent[] {
  return on.size === 0 ? log : log.filter((e) => on.has(e.bot));
}

export function BotLog(): ReactElement {
  const log = useAppStore((s) => s.log);
  const status = useAppStore((s) => s.logStatus);
  const batch = useAppStore((s) => s.batch);
  const states = useMemo(() => deriveBotStates(log, batch), [log, batch]);
  const manager = managerStatus(states, batch, status);
  const [on, setOn] = useState<ReadonlySet<LogSource>>(new Set());
  const shown = useMemo(() => filterLog(log, on), [log, on]);
  const scroller = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  // Follow new lines only while the reader is at the bottom.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el !== null && pinned.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  const toggle = (source: LogSource): void => {
    setOn((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  };

  const { text, icon } = STATUS[status];

  return (
    <section className="card" aria-labelledby="log-title">
      <div className="card-head">
        <h2 id="log-title">Bot log</h2>
        <p className="log-connection" role="status">
          {icon}
          <span>{text}</span>
        </p>
      </div>
      <div className="log-filters" role="group" aria-label="Show lines from">
        <button
          type="button"
          className="toggle-chip"
          aria-pressed={on.size === 0}
          onClick={() => {
            setOn(new Set());
          }}
        >
          All
        </button>
        {SOURCES.map((s) => (
          <button
            key={s}
            type="button"
            className="toggle-chip"
            aria-pressed={on.has(s)}
            onClick={() => {
              toggle(s);
            }}
          >
            {s === "system" ? null : <BotAvatar id={s} />}
            {sourceName(s)}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <div className="empty">
          <p>{log.length === 0 ? "No log lines yet." : "No lines from the bots you picked."}</p>
          <p className="muted">
            {log.length === 0 ? "Drop a video in, then press Run everything. Each bot reports here as it works." : "Pick All to see every line."}
          </p>
        </div>
      ) : (
        <ol
          className="log"
          ref={scroller}
          role="log"
          aria-label="Bot log lines"
          tabIndex={0}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {shown.map((e) => (
            <li key={e.id} className={`log-entry log-${e.level}`}>
              <time dateTime={e.at} className="log-time">
                {formatClock(e.at)}
              </time>
              <span className="log-bot">{sourceName(e.bot)}</span>
              <span className="log-message">{e.message}</span>
            </li>
          ))}
        </ol>
      )}
      <footer className="log-status" role="status">
        {LEVEL_ICON[manager.level]}
        <span>{manager.text}</span>
      </footer>
    </section>
  );
}
