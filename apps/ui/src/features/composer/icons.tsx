/**
 * The chat box extras' icons, drawn as icons.tsx draws, with its helpers: 16×16 in
 * currentColor, solid shapes with their details cut out, or a 1.5 stroke with round ends for
 * an action.
 */
import { line } from '../../icons'

/** Dictate: a solid microphone, its stand a stroke under it. */
export function MicIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="5.25" y="1.25" width="5.5" height="8.75" rx="2.75" />
      <path d="M3.25 7.25a4.75 4.75 0 0 0 9.5 0M8 12v2.5" strokeWidth="1.5" {...line} />
    </svg>
  )
}

/** Pause: two solid bars, as wide apart as Play is heavy. */
export function PauseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="4.4" y="3.4" width="2.7" height="9.2" rx="1.1" />
      <rect x="8.9" y="3.4" width="2.7" height="9.2" rx="1.1" />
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
