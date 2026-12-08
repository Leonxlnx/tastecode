/**
 * The Helpers tool's icon, drawn as his own are (icons.tsx): 16×16, solid in currentColor,
 * details cut out with a mask. His two helpers for that are private to icons.tsx, so the few
 * lines are here again.
 */
import { useId, type ReactNode } from 'react'

function useMaskId(name: string) {
  return `f-subagents-${name}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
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

/** Helpers: a solid figure, head and shoulders, with a smaller one standing behind it, the
    front one's outline cut out of the one behind. */
export function HelpersIcon({ size = 16 }: { size?: number }) {
  const cut = useMaskId('helpers')
  const front = 'M1.25 13.6a4.75 4.3 0 0 1 9.5 0v.25a.9.9 0 0 1-.9.9H2.15a.9.9 0 0 1-.9-.9Z'
  return (
    <svg className="nd-hicon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <Cut id={cut}>
          <circle cx="6" cy="5.1" r="2.65" fill="#000" stroke="#000" strokeWidth="2.2" />
          <path d={front} fill="#000" stroke="#000" strokeWidth="2.2" strokeLinejoin="round" />
        </Cut>
      </defs>
      <g mask={`url(#${cut})`}>
        <circle cx="11.5" cy="5.6" r="2.15" />
        <path d="M8.05 13.85a3.35 3.4 0 0 1 6.7 0a.9.9 0 0 1-.9.9H8.95a.9.9 0 0 1-.9-.9Z" />
      </g>
      <circle cx="6" cy="5.1" r="2.65" />
      <path d={front} />
    </svg>
  )
}
