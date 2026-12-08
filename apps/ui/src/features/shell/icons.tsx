/**
 * The update's icons, drawn as his toolbar actions are (icons.tsx: 16×16, currentColor,
 * 1.5 strokes with round caps and joins, a 1.25px margin). Still, like all of them.
 */

const line = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

/** Update: an arrow coming down onto a line. */
export function UpdateIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M8 2.6v7.4M4.9 7.1 8 10.2l3.1-3.1" strokeWidth="1.5" {...line} />
      <path d="M3.4 13.2h9.2" strokeWidth="1.5" {...line} />
    </svg>
  )
}

/** Later: a clock, its hands at a quarter past. */
export function LaterIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="5.75" strokeWidth="1.5" {...line} />
      <path d="M8 5v3.1l2 1.2" strokeWidth="1.5" {...line} />
    </svg>
  )
}
