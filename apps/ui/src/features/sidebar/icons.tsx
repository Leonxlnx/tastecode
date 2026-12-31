/**
 * The sidebar package's menu icons, drawn as Yolren's own (icons.tsx): 16×16, solid, in
 * currentColor, with their details cut out rather than drawn. The two helpers are copies of
 * icons.tsx's private ones.
 */
import { useId, type ReactNode } from 'react'
import { FOLDER } from '../../pages/NavIcons'

function useMaskId(name: string) {
  return `f-sidebar-${name}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
}

/** Keeps everything except what's drawn inside it (in black). */
function Cut({ id, children }: { id: string; children: ReactNode }) {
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

/** Archive: a solid box under its lid, the box's handle cut out. */
export function ArchiveIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('archive')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M6.4 9.1h3.2" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <rect x="1.25" y="2.25" width="13.5" height="3.5" rx="1.25" />
      <path mask={`url(#${cut})`} d="M2.5 6.75h11v5.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2Z" />
    </svg>
  )
}

/** Bring back from Archived: the same box, an arrow rising out of it cut out. */
export function UnarchiveIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('unarchive')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8 12.1V8.6M6.35 10.1 8 8.45l1.65 1.65" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <rect x="1.25" y="2.25" width="13.5" height="3.5" rx="1.25" />
      <path mask={`url(#${cut})`} d="M2.5 6.75h11v5.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2Z" />
    </svg>
  )
}

/** Snooze: a solid clock, its hands cut out. */
export function SnoozeIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('snooze')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8 4.6V8l2.3 1.5" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.5" />
    </svg>
  )
}

/** Wake now: the same clock, an arrow rising out of it cut out (as for Unarchive). */
export function WakeIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('wake')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M8 10.9V5.3M5.7 7.5 8 5.2l2.3 2.3" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <circle mask={`url(#${cut})`} cx="8" cy="8" r="6.5" />
    </svg>
  )
}

const BELL =
  'M8 1.5a4.5 4.5 0 0 0-4.5 4.5v2.6L2.3 10.7a.85.85 0 0 0 .73 1.3h9.94a.85.85 0 0 0 .73-1.3L12.5 8.6V6A4.5 4.5 0 0 0 8 1.5ZM6.2 13.1a1.85 1.85 0 0 0 3.6 0Z'

/** A chat's notifications: a solid bell; with `off`, struck through. */
export function BellIcon({ size = 16, off = false }: { size?: number; off?: boolean }) {
  const cut = useMaskId('bell')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>{off && <path d="M3.4 1.4 14.6 12.6" strokeWidth="1.6" {...cutLine} />}</Cut>
      </defs>
      <path mask={`url(#${cut})`} d={BELL} />
      {off && (
        <path
          d="M2.2 2.2 13.8 13.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

/** Remove from the sidebar: a solid folder, a minus cut out of it. */
export function RemoveFolderIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('remove-folder')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <path d="M6 8.9h4" strokeWidth="1.5" {...cutLine} />
        </Cut>
      </defs>
      <path mask={`url(#${cut})`} d={FOLDER} />
    </svg>
  )
}

/** An arrow up to a line: to the top of its list. */
export function ToTopIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M3.25 1.75h9.5a.75.75 0 0 1 0 1.5h-9.5a.75.75 0 0 1 0-1.5ZM7.47 5.22a.75.75 0 0 1 1.06 0l3.25 3.25a.75.75 0 1 1-1.06 1.06L8.75 7.56v6.19a.75.75 0 0 1-1.5 0V7.56L5.28 9.53a.75.75 0 0 1-1.06-1.06l3.25-3.25Z" />
    </svg>
  )
}
