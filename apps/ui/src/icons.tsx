import { useId, type ReactNode } from 'react'
import { drawRunning } from './running'

/** A mask id that's unique per icon and safe in url(#…). */
export function useMaskId(name: string) {
  return `yl-${name}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
}

/** Keeps everything except what's drawn inside it (in black). */
export function Cut({ id, children }: { id: string; children: ReactNode }) {
  return (
    <mask id={id} maskUnits="userSpaceOnUse" x="-4" y="-4" width="24" height="24">
      <rect x="-4" y="-4" width="24" height="24" fill="#fff" />
      {children}
    </mask>
  )
}

const cutLine = {
  fill: 'none',
  stroke: '#000',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

export function SettingsIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('settings')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="8" cy="8" r="2.1" fill="#000" />
        </Cut>
      </defs>
      <g mask={`url(#${cut})`}>
        <circle cx="8" cy="8" r="5" />
        {[0, 60, 120, 180, 240, 300].map((angle) => (
          <rect
            key={angle}
            x="6.7"
            y="1.25"
            width="2.6"
            height="3.4"
            rx="1"
            transform={`rotate(${angle} 8 8)`}
          />
        ))}
      </g>
    </svg>
  )
}

export function KeyboardIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('keyboard')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          {[4.1, 6.7, 9.3, 11.9].map((x) => (
            <circle key={x} cx={x} cy="6.3" r="0.85" fill="#000" />
          ))}
          <path d="M5.4 9.7h5.2" strokeWidth="1.6" {...cutLine} />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.25" y="3" width="13.5" height="10" rx="3" />
    </svg>
  )
}

export function HelpIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('help')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path
            d="M6.35 6.25a1.7 1.7 0 1 1 2.45 1.55c-.5.25-.8.62-.8 1.15v.2"
            strokeWidth="1.55"
            {...cutLine}
          />
          <circle cx="8" cy="11.15" r="0.9" fill="#000" />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.5" />
    </svg>
  )
}

export function HideChatIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M9.4 3h3.6v3.6M12.7 3.3 9.3 6.7" strokeWidth="1.6" {...line} />
      <path d="M6.6 13H3V9.4M3.3 12.7l3.4-3.4" strokeWidth="1.6" {...line} />
    </svg>
  )
}

export function RightPanelIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const mask = useMaskId('right-panel')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x="-4" y="-4" width="24" height="24">
          <rect x="-4" y="-4" width="24" height="24" fill="#fff" />
          <rect
            className="yl-panel__window"
            x="9.2"
            y="4"
            width="3"
            height="8"
            rx="1.3"
            fill="#000"
          />
        </mask>
      </defs>
      <rect mask={`url(#${mask})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}

export const line = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

export function PlusIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M8 3.25v9.5M3.25 8h9.5" strokeWidth="1.7" {...line} />
    </svg>
  )
}

export function KeyIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('key')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="5.3" cy="10.7" r="1.25" fill="#000" />
        </Cut>
      </defs>
      <g mask={`url(#${cut})`}>
        <circle cx="5.3" cy="10.7" r="3.8" />
        <path d="M7.9 8.1 13.2 2.8M11.9 4.1l1.5 1.5M10.1 5.9l1.2 1.2" strokeWidth="1.9" {...line} />
      </g>
    </svg>
  )
}

export function BranchIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M4.75 4v8M11.25 4v.9c0 2.6-6.5 2.2-6.5 5.6" strokeWidth="1.5" {...line} />
      <circle cx="4.75" cy="3.4" r="1.85" />
      <circle cx="4.75" cy="12.6" r="1.85" />
      <circle cx="11.25" cy="3.4" r="1.85" />
    </svg>
  )
}

export function NoFolderIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('no-folder')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M3.4 1.9l9.2 12.2" strokeWidth="4.4" {...cutLine} />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M1.5 4.25a2 2 0 0 1 2-2h2.59a1.5 1.5 0 0 1 1.06.44l.91.9h4.44a2 2 0 0 1 2 2v6.16a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Z"
      />
      <path d="M3.4 1.9l9.2 12.2" strokeWidth="1.5" {...line} />
    </svg>
  )
}

export function ChatIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('chat')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M5.1 5.9h5.8M5.1 8.7h3.4" strokeWidth="1.4" {...cutLine} />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M4.6 1.9h6.8a3.1 3.1 0 0 1 3.1 3.1v4.6a3.1 3.1 0 0 1-3.1 3.1H8.6l-2.9 2a.6.6 0 0 1-.94-.5v-1.5h-.16a3.1 3.1 0 0 1-3.1-3.1V5a3.1 3.1 0 0 1 3.1-3.1Z"
      />
    </svg>
  )
}

export function NewTabIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('new-tab')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8 5.5v4.8M5.6 7.9h4.8" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M1.2 13.4c1.3 0 1.9-.7 1.9-2V5.2A2.9 2.9 0 0 1 6 2.3h4a2.9 2.9 0 0 1 2.9 2.9v6.2c0 1.3.6 2 1.9 2Z"
      />
    </svg>
  )
}

export function ForkIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M8 12.2V9.6M4.4 4v1.5c0 1.9 1.6 2.4 3.6 3.2 2-.8 3.6-1.3 3.6-3.2V4"
        strokeWidth="1.5"
        {...line}
      />
      <circle cx="4.4" cy="3.3" r="1.85" />
      <circle cx="11.6" cy="3.3" r="1.85" />
      <circle cx="8" cy="12.7" r="1.85" />
    </svg>
  )
}

export function LaptopIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="2.75" y="2.75" width="10.5" height="7.75" rx="1.8" />
      <rect x="1" y="11.6" width="14" height="1.9" rx="0.95" />
    </svg>
  )
}

export function SendIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M8 12.9V3.4M3.9 7.4 8 3.3l4.1 4.1" strokeWidth="1.8" {...line} />
    </svg>
  )
}

export function PaperclipIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="m10.6 5.6-4.35 4.35a1.3 1.3 0 0 0 1.84 1.84l4.6-4.6a2.8 2.8 0 0 0-3.96-3.96l-4.6 4.6a4.3 4.3 0 0 0 6.08 6.08l3.5-3.5"
        strokeWidth="1.5"
        {...line}
      />
    </svg>
  )
}

export function SlashIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('slash')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M9.6 4.6 6.4 11.4" strokeWidth="1.6" {...cutLine} />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.75" y="1.75" width="12.5" height="12.5" rx="3.4" />
    </svg>
  )
}

export function SearchIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="7.1" cy="7.1" r="4.6" strokeWidth="1.6" {...line} />
      <path d="m10.6 10.6 3.1 3.1" strokeWidth="1.6" {...line} />
    </svg>
  )
}

export function PinIcon({ size: sizeIn, pinned: pinnedIn }: { size?: number; pinned?: boolean }) {
  const size = sizeIn ?? 16
  const pinned = pinnedIn ?? false
  return (
    <svg
      className="yl-pin"
      data-pinned={pinned || undefined}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <g className="yl-pin__body">
        <g transform="rotate(45 8 8)">
          <path className="yl-pin__needle" d="M8 14.75v-4.5" pathLength={1} />
          <path
            className="yl-pin__head"
            d="M5.9 1.75h4.2a1 1 0 0 1 0 2h-.45V6.2c0 1.75 2.85 2.2 2.85 3.55 0 .3-.25.5-.55.5H4.05c-.3 0-.55-.2-.55-.5 0-1.35 2.85-1.8 2.85-3.55V3.75H5.9a1 1 0 0 1 0-2Z"
          />
        </g>
      </g>
    </svg>
  )
}

export function WorktreeIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M4.25 4.2v1.3c0 1.7 3.75 2 3.75 4.3v2.4M11.75 4.2v1.3c0 1.7-3.75 2-3.75 4.3"
        strokeWidth="1.5"
        {...line}
      />
      <circle cx="4.25" cy="3.4" r="1.85" />
      <circle cx="11.75" cy="3.4" r="1.85" />
      <circle cx="8" cy="12.6" r="1.85" />
    </svg>
  )
}

const SHIELD =
  'M8 1.4c.15 0 .3.03.44.09l4.2 1.75c.37.15.61.51.61.91v3.3c0 3.1-2.07 5.73-4.96 6.95a.75.75 0 0 1-.58 0C4.82 13.18 2.75 10.55 2.75 7.45v-3.3c0-.4.24-.76.61-.91l4.2-1.75c.14-.06.29-.09.44-.09Z'

export function ShieldAskIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('shield-ask')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path
            d="M6.6 5.95a1.45 1.45 0 1 1 2.05 1.32c-.4.2-.65.52-.65.96v.12"
            strokeWidth="1.4"
            {...cutLine}
          />
          <circle cx="8" cy="10.25" r="0.8" fill="#000" />
        </Cut>
      </defs>
      <path mask={`url(#${cut})`} d={SHIELD} />
    </svg>
  )
}

export function ShieldCheckIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('shield-check')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="m5.7 7.8 1.55 1.55L10.4 6.2" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <path mask={`url(#${cut})`} d={SHIELD} />
    </svg>
  )
}

export function ShieldReviewIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('shield-review')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path
            d="M4.85 7.7c.8-1.35 1.85-2.05 3.15-2.05s2.35.7 3.15 2.05c-.8 1.35-1.85 2.05-3.15 2.05S5.65 9.05 4.85 7.7Z"
            fill="#000"
          />
          <circle cx="8" cy="7.7" r="0.95" fill="#fff" />
        </Cut>
      </defs>
      <path mask={`url(#${cut})`} d={SHIELD} />
    </svg>
  )
}

export function ActivityIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('activity')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M4 8.4h1.7l1.25-2.6 2.1 4.6 1.25-2h1.7" strokeWidth="1.4" {...cutLine} />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.75" y="2" width="12.5" height="12" rx="3.2" />
    </svg>
  )
}

export function TimelineIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('timeline')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8 4.9V8l2 1.3" strokeWidth="1.45" {...cutLine} />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.4" />
    </svg>
  )
}

export function ListIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="2.9" cy="4" r="1.15" />
      <circle cx="2.9" cy="8" r="1.15" />
      <circle cx="2.9" cy="12" r="1.15" />
      <rect x="5.6" y="3.15" width="8.6" height="1.7" rx="0.85" />
      <rect x="5.6" y="7.15" width="8.6" height="1.7" rx="0.85" />
      <rect x="5.6" y="11.15" width="8.6" height="1.7" rx="0.85" />
    </svg>
  )
}

export function PencilIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M10.6 2.55a1.6 1.6 0 0 1 2.27 0l.58.58a1.6 1.6 0 0 1 0 2.27l-.9.9-2.85-2.85.9-.9Z" />
      <path d="M8.92 4.24 11.77 7.1 5.6 13.26a1.5 1.5 0 0 1-.7.39l-2.16.54a.6.6 0 0 1-.73-.73l.54-2.16c.06-.27.2-.51.39-.7l6.17-6.17Z" />
    </svg>
  )
}

export function UnreadIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('unread')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="12.4" cy="3.6" r="3.4" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M4.6 2.75h6.4a3 3 0 0 1 3 3v4.1a3 3 0 0 1-3 3H7.1l-2.6 1.9c-.4.29-.95 0-.95-.49v-1.5a3 3 0 0 1-1.95-2.81v-4.2a3 3 0 0 1 3-3Z"
      />
      <circle cx="12.4" cy="3.6" r="2.1" />
    </svg>
  )
}

export function WaitingIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 12
  const cut = useMaskId('waiting')
  return (
    <svg className="yl-mark-waiting" width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="6" cy="6" r="2.9" fill="none" stroke="#000" strokeWidth="1.3" />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="6" cy="6" r="5.5" fill="currentColor" />
    </svg>
  )
}

/** A thought: a cloud with its two small ones under it. */
export function ThoughtIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M5.1 10.6a3.35 3.35 0 0 1-.55-6.65 4 4 0 0 1 7.2.6 3.05 3.05 0 0 1-.85 6.05Z" />
      <circle cx="4.7" cy="12.6" r="1.3" />
      <circle cx="2.4" cy="14.6" r="0.8" />
    </svg>
  )
}

/** Work under way: the app's one sign for it (running.worker.ts). `still` where the same work is
    already seen moving: one thing moves for one thing that runs. */
export function RunningIcon({ still }: { still?: boolean | undefined }) {
  if (still)
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
        <path d="M0 6h4v4H0Z" opacity="0.45" />
        <path d="M6 6h4v4H6Z" opacity="0.7" />
        <path d="M12 6h4v4h-4Z" />
      </svg>
    )
  return (
    <span className="yl-run" aria-hidden>
      <span
        className="yl-run__dots"
        ref={(place) => {
          if (place) return drawRunning(place)
        }}
      />
    </span>
  )
}

export function FailedIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 12
  const cut = useMaskId('failed')
  return (
    <svg className="yl-mark-failed" width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M6 3.3v3.1" strokeWidth="1.5" {...cutLine} />
          <circle cx="6" cy="8.55" r="0.85" fill="#000" />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="6" cy="6" r="5.5" fill="currentColor" />
    </svg>
  )
}

export function LimitIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('limit')
  return (
    <svg className="yl-mark-limit" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M6 4.6h4c-.2 1.1-.95 1.85-2 2.65-1.05-.8-1.8-1.55-2-2.65Z" fill="#000" />
        </Cut>
      </defs>
      <g mask={`url(#${cut})`} fill="currentColor">
        <rect x="3" y="1.25" width="10" height="1.9" rx="0.95" />
        <rect x="3" y="12.85" width="10" height="1.9" rx="0.95" />
        <path d="M4.3 3h7.4v.75c0 1.95-1.5 3.2-2.75 4.25 1.25 1.05 2.75 2.3 2.75 4.25V13H4.3v-.75c0-1.95 1.5-3.2 2.75-4.25C5.8 6.95 4.3 5.7 4.3 3.75Z" />
      </g>
    </svg>
  )
}

export function WarningIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 14
  const cut = useMaskId('warning')
  return (
    <svg className="yl-mark-warning" width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M7 5v2.8" strokeWidth="1.7" {...cutLine} />
          <circle cx="7" cy="10.4" r="0.95" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M7 1.9 12.9 12.1H1.1Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ChangesIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('changes')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M7.6 6v4M5.6 8h4M5.6 12h4" strokeWidth="1.4" {...cutLine} />
        </Cut>
      </defs>
      {/* A sheet with its corner folded over, what came and what went cut out of it. */}
      <g mask={`url(#${cut})`}>
        <path d="M4.6 1.2h4.6v2.6a2 2 0 0 0 2 2h2.3v6.6a2.4 2.4 0 0 1-2.4 2.4H4.6a2.4 2.4 0 0 1-2.4-2.4V3.6a2.4 2.4 0 0 1 2.4-2.4Z" />
      </g>
      <path d="M10.6 1.5v2.3c0 .33.27.6.6.6h2.2c-.1-.24-.25-.46-.44-.65l-1.7-1.8a2.4 2.4 0 0 0-.66-.45Z" />
    </svg>
  )
}

export function FilesIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M1.5 4.1a2 2 0 0 1 2-2h2.4a1.5 1.5 0 0 1 1.1.46l.86.92h4.64a2 2 0 0 1 2 2v.12H1.5Z" />
      <path d="M1.5 6.9h13v4.6a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Z" />
    </svg>
  )
}

export function TerminalIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('terminal')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="m4.9 5.6 2.2 2.2-2.2 2.2" strokeWidth="1.5" {...cutLine} />
          <path d="M8.6 10.4h2.6" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}

export function BrowserIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('browser')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <ellipse cx="8" cy="8" rx="2.5" ry="6.6" strokeWidth="1.3" {...cutLine} />
          <path d="M1.6 8h12.8" strokeWidth="1.3" {...cutLine} />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.6" />
    </svg>
  )
}

export function SideChatIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('side-chat')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="5.2" cy="7.3" r="1.05" fill="#000" />
          <circle cx="8" cy="7.3" r="1.05" fill="#000" />
          <circle cx="10.8" cy="7.3" r="1.05" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M4.6 1.9h6.8a3.1 3.1 0 0 1 3.1 3.1v4.6a3.1 3.1 0 0 1-3.1 3.1H8.6l-2.9 2a.6.6 0 0 1-.94-.5v-1.5h-.16a3.1 3.1 0 0 1-3.1-3.1V5a3.1 3.1 0 0 1 3.1-3.1Z"
      />
    </svg>
  )
}

export function TasksIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('tasks')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path
            d="M6.9 7.5v3.6l3.1-1.8Z"
            fill="#000"
            stroke="#000"
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
        </Cut>
      </defs>
      <rect x="3.6" y="1.6" width="8.8" height="2.3" rx="1.15" />
      <rect mask={`url(#${cut})`} x="1.5" y="5" width="13" height="9.5" rx="3.2" />
    </svg>
  )
}

export function SimulatorIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('simulator')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <rect x="6.5" y="3.3" width="3" height="1.25" rx="0.62" fill="#000" />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="3.9" y="1.5" width="8.2" height="13" rx="2.6" />
    </svg>
  )
}

export function RefreshIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="yl-refresh" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M12.9 8a4.9 4.9 0 1 1-1.44-3.47" strokeWidth="1.5" {...line} />
      <path d="M12.1 2.4v2.9H9.2" strokeWidth="1.5" {...line} />
    </svg>
  )
}

/** Chats brought in: down into a tray. */
export function ImportIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 1.7v3.5" strokeWidth="1.9" {...line} />
      <path d="M4.9 4.9h6.2c.5 0 .74.6.4.95l-3 3.05a.7.7 0 0 1-1 0l-3-3.05a.56.56 0 0 1 .4-.95Z" />
      <path d="M2 9.6c0-.4.3-.7.7-.7h1.5c.26 0 .5.13.63.35l.72 1.17c.13.21.36.33.6.33h3.7c.24 0 .47-.12.6-.33l.72-1.17a.74.74 0 0 1 .63-.35h1.5c.4 0 .7.3.7.7v1.9a2.6 2.6 0 0 1-2.6 2.6H4.6A2.6 2.6 0 0 1 2 11.5Z" />
    </svg>
  )
}

/** What runs by itself on its day. */
export function CalendarIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('calendar')
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M1 7h14" strokeWidth="1.3" {...cutLine} />
          <path d="M5.2 1.6v2.6M10.8 1.6v2.6" strokeWidth="3.6" {...cutLine} />
          <circle cx="8" cy="10.6" r="1.15" fill="#000" />
        </Cut>
      </defs>
      <rect
        mask={`url(#${cut})`}
        x="1.75"
        y="2.6"
        width="12.5"
        height="11.65"
        rx="3"
        fill="currentColor"
      />
      <path d="M5.2 1.7v2.4M10.8 1.7v2.4" strokeWidth="1.6" {...line} />
    </svg>
  )
}

export function HistoryIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M3.2 8a4.8 4.8 0 1 1 1.41 3.39" strokeWidth="1.5" {...line} />
      <path d="M1.7 6.5 3.2 8l1.5-1.5" strokeWidth="1.5" {...line} />
      <path d="M8 5.3V8l1.8 1.1" strokeWidth="1.5" {...line} />
    </svg>
  )
}

export function PopOutIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M13.25 7V5.1a2.35 2.35 0 0 0-2.35-2.35H4.1A2.35 2.35 0 0 0 1.75 5.1v5.8a2.35 2.35 0 0 0 2.35 2.35H6.5"
        strokeWidth="1.5"
        {...line}
      />
      <rect x="8.5" y="9" width="6" height="4.75" rx="1.4" fill="currentColor" />
    </svg>
  )
}

export function ArrowIcon({
  size: sizeIn,
  forward: forwardIn,
}: {
  size?: number
  forward?: boolean
}) {
  const size = sizeIn ?? 16
  const forward = forwardIn ?? false
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
      style={forward ? { scale: '-1 1' } : undefined}
    >
      <path d="M12.6 8H3.6M7.4 4.1 3.5 8l3.9 3.9" strokeWidth="1.6" {...line} />
    </svg>
  )
}

export function PlayIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M5.2 4.42v7.16a1.05 1.05 0 0 0 1.6.9l5.86-3.58a1.05 1.05 0 0 0 0-1.8L6.8 3.52a1.05 1.05 0 0 0-1.6.9Z" />
    </svg>
  )
}

export function StopIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="4.4" y="4.4" width="7.2" height="7.2" rx="1.8" />
    </svg>
  )
}

export function PowerIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M5.1 4.3a5 5 0 1 0 5.8 0" strokeWidth="1.5" {...line} />
      <path d="M8 2.4v5" strokeWidth="1.5" {...line} />
    </svg>
  )
}

export function ExternalIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M12.4 9.2v2.3a1.9 1.9 0 0 1-1.9 1.9h-6a1.9 1.9 0 0 1-1.9-1.9v-6a1.9 1.9 0 0 1 1.9-1.9h2.3"
        strokeWidth="1.5"
        {...line}
      />
      <path d="M9.4 2.6h4v4M13.2 2.8 8 8" strokeWidth="1.5" {...line} />
    </svg>
  )
}

export function CollapseIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="m5.2 2.9 2.8 2.6 2.8-2.6M5.2 13.1 8 10.5l2.8 2.6" strokeWidth="1.5" {...line} />
    </svg>
  )
}

export function FileIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('file')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M9.2 1.6v2.6a1.3 1.3 0 0 0 1.3 1.3h2.6" strokeWidth="1.2" {...cutLine} />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M4.6 1.6h4.75l3.85 3.85v7.05a1.9 1.9 0 0 1-1.9 1.9H4.6a1.9 1.9 0 0 1-1.9-1.9V3.5a1.9 1.9 0 0 1 1.9-1.9Z"
      />
    </svg>
  )
}

export function FilePlusIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M9 2.4H5.1a1.8 1.8 0 0 0-1.8 1.8v7.6a1.8 1.8 0 0 0 1.8 1.8h3.2M9 2.4l3.7 3.7V8M9 2.4v2.5a1.2 1.2 0 0 0 1.2 1.2h2.5"
        strokeWidth="1.4"
        {...line}
      />
      <path d="M12.3 10.2v4.2M10.2 12.3h4.2" strokeWidth="1.4" {...line} />
    </svg>
  )
}

export function FolderPlusIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M2.3 4.4a1.6 1.6 0 0 1 1.6-1.6h2.1c.4 0 .8.17 1.08.46l.9.94h4.12a1.6 1.6 0 0 1 1.6 1.6v5.8a1.6 1.6 0 0 1-1.6 1.6H3.9a1.6 1.6 0 0 1-1.6-1.6Z"
        strokeWidth="1.4"
        {...line}
      />
      <path d="M8 7.3v3.8M6.1 9.2h3.8" strokeWidth="1.4" {...line} />
    </svg>
  )
}

export function NewFileIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('new-file')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M9.2 1.6v2.6a1.3 1.3 0 0 0 1.3 1.3h2.6" strokeWidth="1.2" {...cutLine} />
          <path d="M7.95 7.6v4.2M5.85 9.7h4.2" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M4.6 1.6h4.75l3.85 3.85v7.05a1.9 1.9 0 0 1-1.9 1.9H4.6a1.9 1.9 0 0 1-1.9-1.9V3.5a1.9 1.9 0 0 1 1.9-1.9Z"
      />
    </svg>
  )
}

export function DuplicateIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('duplicate')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <rect x="4.6" y="4.6" width="10.4" height="10.4" rx="2.9" fill="#000" />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.4" y="1.4" width="9.4" height="9.4" rx="2.4" />
      <rect x="5.8" y="5.8" width="8.8" height="8.8" rx="2.2" />
    </svg>
  )
}

export function PathIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('path')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M9.6 4.6 6.4 11.4" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}

export function RelativePathIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('relpath')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="5.3" cy="10.6" r="1.1" fill="#000" />
          <path d="M11.1 4.6 8.4 11.4" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}

export function TrashIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('trash')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M6.5 7.3v4.2M9.5 7.3v4.2" strokeWidth="1.3" {...cutLine} />
        </Cut>
      </defs>
      <path d="M6.3 1.7h3.4a1 1 0 0 1 1 1v.8h2.8a.75.75 0 0 1 0 1.5H2.5a.75.75 0 0 1 0-1.5h2.8v-.8a1 1 0 0 1 1-1Z" />
      <path
        mask={`url(#${cut})`}
        d="M3.4 5.9h9.2l-.62 6.66a1.9 1.9 0 0 1-1.89 1.72H5.91a1.9 1.9 0 0 1-1.89-1.72Z"
      />
    </svg>
  )
}

export function CameraIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('camera')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="8" cy="8.65" r="2.85" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M1.6 6.15c0-1.1.9-2 2-2h1.35l.86-1.24c.2-.3.53-.46.88-.46h2.62c.35 0 .68.17.88.46l.86 1.24h1.35c1.1 0 2 .9 2 2v5.4c0 1.1-.9 2-2 2H3.6c-1.1 0-2-.9-2-2Z"
      />
      <circle cx="8" cy="8.65" r="1.6" />
    </svg>
  )
}

export function RecordIcon({ size: sizeIn, on: onIn }: { size?: number; on?: boolean }) {
  const size = sizeIn ?? 16
  const on = onIn ?? false
  const cut = useMaskId('record')
  return (
    <svg
      className="nd-icon yl-record"
      data-on={on || undefined}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <defs>
        <Cut id={cut}>
          <circle cx="8" cy="8" r="4.8" fill="#000" />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.4" />
      <rect className="yl-record__mark" x="4.85" y="4.85" width="6.3" height="6.3" />
    </svg>
  )
}

export function AppearanceIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('moon')
  return (
    <svg
      className="nd-icon yl-appearance"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <defs>
        <Cut id={cut}>
          <circle cx="11.1" cy="4.9" r="4.4" fill="#000" />
        </Cut>
      </defs>
      <g className="yl-appearance__sun">
        <circle cx="8" cy="8" r="3" />
        {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
          <rect
            key={angle}
            x="7.25"
            y="0.9"
            width="1.5"
            height="2.5"
            rx="0.75"
            transform={`rotate(${angle} 8 8)`}
          />
        ))}
      </g>
      <circle className="yl-appearance__moon" mask={`url(#${cut})`} cx="8" cy="8" r="6" />
    </svg>
  )
}

export function PhotoIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('photo')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="10.5" cy="5.8" r="1.35" fill="#000" />
          <path
            d="M3.3 12.2 6.1 8.8l2.5 2.6 1.5-1.5 2.6 2.3Z"
            strokeWidth="0.6"
            {...cutLine}
            fill="#000"
          />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.5" y="2.2" width="13" height="11.6" rx="3" />
    </svg>
  )
}

export function LocationIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M13.3 2.1a.55.55 0 0 1 .62.62l-4.1 10.9a.6.6 0 0 1-1.13-.06L7.4 8.6 2.43 7.3a.6.6 0 0 1-.06-1.13Z" />
    </svg>
  )
}

export function TextSizeIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="m1.8 13 3.4-9.5h.6L9.2 13M3.1 9.8h4.8" strokeWidth="1.7" {...line} />
      <path d="m9.6 13 2.3-6h.4l2.3 6M10.5 11h3.2" strokeWidth="1.5" {...line} />
    </svg>
  )
}

export function StatusBarIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="1.8" y="9.6" width="2.4" height="3.6" rx="0.8" />
      <rect x="5.3" y="7.4" width="2.4" height="5.8" rx="0.8" />
      <rect x="8.8" y="5.1" width="2.4" height="8.1" rx="0.8" />
      <rect x="12.3" y="2.8" width="2.4" height="10.4" rx="0.8" />
    </svg>
  )
}

export function ContrastIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('contrast')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8 3.9a4.1 4.1 0 0 0 0 8.2Z" fill="#000" />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.2" />
    </svg>
  )
}

export function MoreIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="3.5" cy="8" r="1.5" />
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="12.5" cy="8" r="1.5" />
    </svg>
  )
}

export function HomeButtonIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('home-button')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <rect x="6.5" y="9.3" width="3" height="6" rx="0.9" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M8 2.7 13.3 7.4v5.2a.9.9 0 0 1-.9.9H3.6a.9.9 0 0 1-.9-.9V7.4Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function GlobeIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('globe')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path
            d="M1 8h14M8 1.3c-1.55 1.75-2.35 4-2.35 6.7S6.45 12.95 8 14.7c1.55-1.75 2.35-4 2.35-6.7S9.55 3.05 8 1.3Z"
            strokeWidth="1.2"
            {...cutLine}
          />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.4" />
    </svg>
  )
}

export function ToolIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('tool')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8.9 3.9 5.6 8.5h2.6l-1.1 3.6 3.3-4.6H7.8Z" fill="#000" />
        </Cut>
      </defs>
      <rect mask={`url(#${cut})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}

export function InfoIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('info')
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="8" cy="4.95" r="0.95" fill="#000" />
          <path d="M8 7.6v3.6" strokeWidth="1.6" {...cutLine} />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.5" />
    </svg>
  )
}

export function TaskDoneIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 12
  const cut = useMaskId('task-done')
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <defs>
        <mask id={cut} maskUnits="userSpaceOnUse" x="0" y="0" width="12" height="12">
          <rect width="12" height="12" fill="#fff" />
          <path d="m3.7 6.2 1.6 1.6 3-3.4" strokeWidth="1.4" {...cutLine} />
        </mask>
      </defs>
      <circle mask={`url(#${cut})`} cx="6" cy="6" r="5.25" fill="currentColor" />
    </svg>
  )
}

export function TaskOpenIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 12
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

export function MergedIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="4.5" cy="3.5" r="2" />
      <circle cx="4.5" cy="12.5" r="2" />
      <circle cx="11.5" cy="10" r="2" />
      <path
        d="M4.5 5.5v5M4.5 5.75c.4 2.6 2.4 4.1 5 4.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** An open pull request: one branch goes into the other. */
export function PrOpenIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="4.5" cy="3.5" r="2" />
      <circle cx="4.5" cy="12.5" r="2" />
      <circle cx="11.5" cy="12.5" r="2" />
      <path
        d="M4.5 5.5v5M11.5 10.5V6.3c0-1.3-.7-2-2-2H8.2M10 2.3l-2 2 2 2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** A draft: its branch is not whole yet. */
export function PrDraftIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="4.5" cy="3.5" r="2" />
      <circle cx="4.5" cy="12.5" r="2" />
      <circle cx="11.5" cy="12.5" r="2" />
      <path
        d="M4.5 5.5v5M11.5 3.5v.01M11.5 7.5v.01"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function PrClosedIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="4.5" cy="3.5" r="2" />
      <circle cx="4.5" cy="12.5" r="2" />
      <circle cx="11.5" cy="12.5" r="2" />
      <path
        d="M4.5 5.5v5M9.5 2.5l4 4m0-4-4 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CheckDiscIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 12
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <path
        fillRule="evenodd"
        d="M6 0a6 6 0 1 1 0 12A6 6 0 0 1 6 0Zm2.53 4.22a.75.75 0 0 0-1.06 0L5.25 6.44l-.72-.72a.75.75 0 1 0-1.06 1.06l1.25 1.25a.75.75 0 0 0 1.06 0l2.75-2.75a.75.75 0 0 0 0-1.06Z"
      />
    </svg>
  )
}

export function PlugIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M5.25 1.5a.75.75 0 0 1 .75.75V4.5h4V2.25a.75.75 0 0 1 1.5 0V4.5h.25c.69 0 1.25.56 1.25 1.25V7a5 5 0 0 1-4.25 4.94v2.31a.75.75 0 0 1-1.5 0v-2.31A5 5 0 0 1 3 7V5.75c0-.69.56-1.25 1.25-1.25h.25V2.25a.75.75 0 0 1 .75-.75Z" />
    </svg>
  )
}

export function AgentsIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        fillRule="evenodd"
        d="M4 2h8a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Zm.72 3.97a.75.75 0 0 0 0 1.06L5.94 8.25 4.72 9.47a.75.75 0 1 0 1.06 1.06l1.75-1.75a.75.75 0 0 0 0-1.06L5.78 5.97a.75.75 0 0 0-1.06 0ZM8.5 9.25a.75.75 0 0 0 0 1.5h2.75a.75.75 0 0 0 0-1.5H8.5Z"
      />
    </svg>
  )
}

export function YouIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M4.5 2.5h7a3 3 0 0 1 3 3v3.25a3 3 0 0 1-2.25 2.9v1.6a.6.6 0 0 1-.98.47L9.06 11.75H4.5a3 3 0 0 1-3-3V5.5a3 3 0 0 1 3-3Z" />
    </svg>
  )
}

export function ProfileIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="5.2" r="2.95" />
      <path d="M2.6 13.15c0-2.6 2.4-4.45 5.4-4.45s5.4 1.85 5.4 4.45c0 .68-.53 1.1-1.2 1.1H3.8c-.67 0-1.2-.42-1.2-1.1Z" />
    </svg>
  )
}

export function QuestionIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  const cut = useMaskId('question')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path
            d="M6.6 5.05a1.45 1.45 0 1 1 2.05 1.32c-.4.2-.65.52-.65.96v.12"
            strokeWidth="1.4"
            {...cutLine}
          />
          <circle cx="8" cy="9.35" r="0.8" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M11.5 2.5h-7a3 3 0 0 0-3 3v3.25a3 3 0 0 0 2.25 2.9v1.6a.6.6 0 0 0 .98.47l2.21-1.97h4.56a3 3 0 0 0 3-3V5.5a3 3 0 0 0-3-3Z"
      />
    </svg>
  )
}

export function GitHubIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  )
}

export function ReviewIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        fillRule="evenodd"
        d="M8 3c3.1 0 5.5 2.1 6.7 4.33a1.4 1.4 0 0 1 0 1.34C13.5 10.9 11.1 13 8 13s-5.5-2.1-6.7-4.33a1.4 1.4 0 0 1 0-1.34C2.5 5.1 4.9 3 8 3Zm0 2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z"
      />
    </svg>
  )
}

export function SkippedIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 12
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <path
        fillRule="evenodd"
        d="M6 0a6 6 0 1 1 0 12A6 6 0 0 1 6 0ZM3.75 5.25a.75.75 0 0 0 0 1.5h4.5a.75.75 0 0 0 0-1.5h-4.5Z"
      />
    </svg>
  )
}

export function CopyIcon({ size: sizeIn }: { size?: number }) {
  const size = sizeIn ?? 16
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M7 4.5h5A2.5 2.5 0 0 1 14.5 7v5a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 12V7A2.5 2.5 0 0 1 7 4.5Z" />
      <path
        d="M11.25 3A1.75 1.75 0 0 0 9.5 1.75H4A2.25 2.25 0 0 0 1.75 4v5.5A1.75 1.75 0 0 0 3 11.18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}
