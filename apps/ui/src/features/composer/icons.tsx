/**
 * The chat box extras' icons, drawn as icons.tsx draws: 16×16 in currentColor, solid shapes
 * with their details cut out, or a 1.5 stroke with round ends for an action. The two helpers
 * are icons.tsx's, copied (they're private to that file).
 */
import { useId, type ReactNode } from 'react'

/** A mask id that's unique per icon and safe in url(#…). */
function useMaskId(name: string) {
  return `f-composer-${name}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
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

const line = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

/** Dictate: a solid microphone, its stand a stroke under it. */
export function MicIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="5.25" y="1.25" width="5.5" height="8.75" rx="2.75" />
      <path d="M3.25 7.25a4.75 4.75 0 0 0 9.5 0M8 12v2.5" strokeWidth="1.5" {...line} />
    </svg>
  )
}

/** Creatify: a solid painter's palette, its thumb hole and three paint wells cut out. */
export function PaletteIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('palette')
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="5" cy="6.6" r="1.15" fill="#000" />
          <circle cx="8.1" cy="4.5" r="1.15" fill="#000" />
          <circle cx="11.2" cy="6.4" r="1.15" fill="#000" />
          <circle cx="9.9" cy="10.6" r="1.45" fill="#000" />
        </Cut>
      </defs>
      <path
        mask={`url(#${cut})`}
        d="M8 1.25C4.27 1.25 1.25 4.06 1.25 7.75c0 3.6 2.9 7 6.4 7 1.25 0 1.95-.8 1.95-1.75 0-.5-.2-.85-.45-1.2-.25-.33-.4-.6-.4-.95 0-.75.6-1.3 1.4-1.3h1.2c2.15 0 3.4-1.45 3.4-3.35 0-2.95-3.02-4.95-6.75-4.95Z"
      />
    </svg>
  )
}

/** Throw away: a cross. */
export function CrossIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" strokeWidth="1.5" {...line} />
    </svg>
  )
}
