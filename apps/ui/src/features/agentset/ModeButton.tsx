/**
 * The mode a model offers with its effort (Ultracode, Persistent), as the end of the effort
 * slider's own track: a seat of the thumb's height with the mode's name on it, past the highest
 * level. A mode beside the level fills the rest of the track to its end; one that runs in the
 * level's place has the thumb slide over and sit on the name.
 *
 * It was a button of its own left of the slider until 2026-12-26 (the user: "it appears late",
 * "looks non fitting, aka randomly placed"): it hung outside the box the slider opens in.
 */
import { useRef } from 'react'
import { Tip } from '../../Tip'
import '../../styles/features/models.css'
import type { Mode } from './modes'

/** The name's room at each side of its seat. */
const PAD = 11
/** The sign before the name, with its gap. */
const SIGN = 13

/** More power, to be switched on: what tells the seat from one more level. */
const Bolt = () => (
  <svg width="9" height="11" viewBox="0 0 9 11" aria-hidden>
    <path d="M5.6.6 1 6.1c-.2.3 0 .6.3.6h2.4L3 10.1c-.1.4.4.6.6.3l4.4-5.5c.2-.3 0-.6-.3-.6H5.4L6.2.9C6.3.5 5.8.3 5.6.6Z" />
  </svg>
)

/** How wide the seat for a mode's name is, measured in the page the slider opens in. */
export function seatWidth(name: string, host: Element | null | undefined) {
  if (!host) return 0
  const word = document.createElement('span')
  word.className = 'f-seat f-seat--measure'
  word.textContent = name
  host.append(word)
  const width = Math.ceil(word.getBoundingClientRect().width) + SIGN + 2 * PAD
  word.remove()
  return width
}

/** The seat as one of the slider's layers shows it: the track, the fill over it, the thumb. */
export function ModeSeat({
  name,
  left,
  width,
  kind,
}: {
  name: string
  left: number
  width: number
  kind?: string | undefined
}) {
  return (
    <span className={kind ? `f-seat ${kind}` : 'f-seat'} style={{ left, width }} aria-hidden>
      <Bolt />
      {name}
    </span>
  )
}

/** What is pressed: over all of the layers, with nothing of its own but the ring of its focus. */
export function ModeButton({
  mode,
  left,
  width,
  onLit,
  tooSoon,
}: {
  mode: Mode
  left: number
  width: number
  onLit: (lit: boolean) => void
  /** The slider has only just opened under the pointer: a press now is the second of a double click
      on what opened it. */
  tooSoon: () => boolean
}) {
  // A drag that began on the levels and is let go over here is not a press.
  const pressed = useRef(false)
  return (
    <button
      type="button"
      role="switch"
      className="f-mode yl-tipped"
      aria-checked={mode.on}
      aria-label={mode.name}
      aria-description={mode.description}
      data-instead={mode.instead || undefined}
      style={{ left, width }}
      onPointerEnter={() => onLit(true)}
      onPointerLeave={() => {
        pressed.current = false
        onLit(false)
      }}
      onPointerDown={() => (pressed.current = !tooSoon())}
      onClick={(e) => {
        const here = pressed.current || e.detail === 0
        pressed.current = false
        if (here) mode.set(!mode.on)
      }}
    >
      {mode.description && <Tip label={mode.description} above />}
    </button>
  )
}
