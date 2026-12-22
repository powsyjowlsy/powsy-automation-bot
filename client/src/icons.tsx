import type { BotId } from "@powsy/shared";
import type { ReactElement } from "react";

interface IconProps {
  readonly className?: string;
}

const base = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
} as const;

export function CheckIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.5 2.5L16 9.5" />
    </svg>
  );
}

export function WarnIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M12 3.5L2.5 20h19L12 3.5z" />
      <path d="M12 10v4.5M12 17.5v.01" />
    </svg>
  );
}

export function FailIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </svg>
  );
}

export function SunIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

export function MoonIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </svg>
  );
}

export function RefreshIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4" />
    </svg>
  );
}

export function MenuIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  );
}

export function CloseIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function PlayIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M8 5.5v13l10.5-6.5L8 5.5z" />
    </svg>
  );
}

export function CopyIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h8" />
    </svg>
  );
}

export function UploadIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

export function InfoIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.5v.01" />
    </svg>
  );
}

export function BlockIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M5.6 5.6l12.8 12.8" />
    </svg>
  );
}

export function EngineIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M9.5 9.5h5v5h-5zM9 2.5V6M15 2.5V6M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5" />
    </svg>
  );
}

export function IdleIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 12h7" />
    </svg>
  );
}

export function WorkingIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" opacity="0.3" />
      <path d="M12 3a9 9 0 0 1 9 9" />
    </svg>
  );
}

export function PlusIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function TrashIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" />
    </svg>
  );
}

export function FilmIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
      <path d="M7.5 3.5v17M16.5 3.5v17M3.5 8h4M3.5 12h4M3.5 16h4M16.5 8h4M16.5 12h4M16.5 16h4" />
    </svg>
  );
}

export function HelpIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.2" />
      <path d="M12 17h.01" />
    </svg>
  );
}

export function HandIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M4 13.5l4.5 4.5c1 1 2.2 1.5 3.5 1.5h3.5a4 4 0 0 0 4-4V9.5a1.5 1.5 0 0 0-3 0V12" />
      <path d="M16.5 12V6.5a1.5 1.5 0 0 0-3 0V11.5M13.5 11.5V5a1.5 1.5 0 0 0-3 0v6.5M10.5 11.5V7a1.5 1.5 0 0 0-3 0v7.5L6 13a1.5 1.5 0 0 0-2 .5" />
    </svg>
  );
}

export function OfficeIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 9h2a2 2 0 0 1 2 2v10M2.5 21h19M8 7.5h4M8 11.5h4M8 15.5h4" />
    </svg>
  );
}

export function CanvasIcon({ className }: IconProps): ReactElement {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="3.5" width="7" height="6" rx="1.5" />
      <rect x="14" y="14.5" width="7" height="6" rx="1.5" />
      <path d="M10 6.5h5.5a2 2 0 0 1 2 2v6" />
    </svg>
  );
}

/** A small cube in the bot's colour. The colours come from the stylesheet. */
export function BotAvatar({ id, className }: IconProps & { readonly id: BotId }): ReactElement {
  const classes = `bot-avatar bot-avatar-${id}${className === undefined ? "" : ` ${className}`}`;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false" className={classes}>
      <path className="bot-avatar-top" d="M8 1l7 3.5L8 8 1 4.5z" />
      <path className="bot-avatar-left" d="M1 4.5L8 8v7l-7-3.5z" />
      <path className="bot-avatar-right" d="M15 4.5L8 8v7l7-3.5z" />
    </svg>
  );
}
