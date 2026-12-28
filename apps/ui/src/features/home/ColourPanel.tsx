/** What a face wears: one of the app's colours, two that run into each other, or the person's own. */
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import {
  BLENDS,
  FACE_COLOURS,
  inkOf,
  inksFor,
  OWN,
  SOLIDS,
  type FaceColour,
  type Hues,
} from './colours'
import { setFace, type Face } from './face'

/** How far a knob's middle stays inside the rail (home-edit.css). */
const EDGE = 14
/** From the first hue to the one a blend begins with: far enough to be seen, near enough to mix well. */
const APART = 70
const round = (hue: number) => ((Math.round(hue) % 360) + 360) % 360

/** Every hue there is, on one rail: a knob for the colour, and a second one where it runs into another. */
function HueRail({
  hues,
  worn,
  onChange,
}: {
  hues: Hues
  worn: boolean
  onChange: (hues: Hues) => void
}) {
  const rail = useRef<HTMLDivElement>(null)
  const [held, setHeld] = useState<number | null>(null)
  const put = (nth: number, hue: number) =>
    onChange(
      hues.length === 1 ? [round(hue)] : nth === 0 ? [round(hue), hues[1]] : [hues[0], round(hue)],
    )
  const at = (e: PointerEvent) => {
    const box = rail.current!.getBoundingClientRect()
    const part = (e.clientX - box.left - EDGE) / (box.width - EDGE * 2)
    // The end is the start again, and would jump there.
    return Math.min(359, Math.max(0, part * 360))
  }
  const onKeyDown = (nth: number) => (e: KeyboardEvent) => {
    const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]
    if (!way) return
    e.preventDefault()
    put(nth, hues[nth]! + way * (e.shiftKey ? 20 : 5))
  }
  return (
    <div
      ref={rail}
      className="f-hues"
      data-worn={worn || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        const hue = at(e)
        const far = hues.map((one) => Math.abs(one - hue))
        const nth = far.length > 1 && far[1]! < far[0]! ? 1 : 0
        e.currentTarget.setPointerCapture(e.pointerId)
        setHeld(nth)
        put(nth, hue)
        ;(rail.current?.children[nth] as HTMLElement | undefined)?.focus({ preventScroll: true })
        e.preventDefault()
      }}
      onPointerMove={(e) => held !== null && put(held, at(e))}
      onPointerUp={() => setHeld(null)}
      onPointerCancel={() => setHeld(null)}
    >
      {hues.map((hue, nth) => (
        <span
          key={nth}
          className="f-hues__knob"
          role="slider"
          tabIndex={0}
          aria-label={nth ? 'Second color' : 'Your own color'}
          aria-valuemin={0}
          aria-valuemax={359}
          aria-valuenow={hue}
          data-held={held === nth || undefined}
          style={{ '--at': hue / 360, '--own': inkOf(hue) } as CSSProperties}
          onKeyDown={onKeyDown(nth)}
        />
      ))}
    </div>
  )
}

export function ColourPanel({ face }: { face: Face }) {
  const swatches = useRef<HTMLSpanElement>(null)
  const onSwatchKey = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key]
    if (!by) return
    e.preventDefault()
    const all = FACE_COLOURS.map((one) => one.id)
    const to = all[(all.indexOf(face.colour) + by + all.length) % all.length]!
    setFace({ colour: to })
    swatches.current?.querySelector<HTMLElement>(`[data-colour='${to}']`)?.focus()
  }
  const swatch = ({ id, label }: { id: FaceColour; label: string }) => (
    <button
      key={id}
      type="button"
      className="f-ink"
      role="radio"
      data-colour={id}
      aria-label={label}
      aria-checked={face.colour === id}
      tabIndex={face.colour === id ? 0 : -1}
      title={label}
      style={inksFor(id, face.hues) as CSSProperties}
      onClick={() => setFace({ colour: id })}
    />
  )
  const blends = face.hues.length > 1
  return (
    <div className="f-colours">
      <div className="f-colours__row">
        <span
          ref={swatches}
          className="f-inks"
          role="radiogroup"
          aria-label="Color"
          onKeyDown={onSwatchKey}
        >
          {SOLIDS.map(swatch)}
          <i aria-hidden />
          {BLENDS.map(swatch)}
          <i aria-hidden />
          {swatch(OWN)}
        </span>
        {/* A drawing ends as it was drawn. */}
        {face.face !== 'drawn' && (
          <button
            type="button"
            className="f-toggle"
            role="switch"
            aria-checked={face.fade}
            onClick={() => setFace({ fade: !face.fade })}
          >
            Fade out
            <span className="yl-switch" data-on={face.fade || undefined} aria-hidden />
          </button>
        )}
      </div>
      <div className="f-colours__row">
        <HueRail
          hues={face.hues}
          worn={face.colour === OWN.id}
          onChange={(hues) => setFace({ colour: OWN.id, hues })}
        />
        <button
          type="button"
          className="f-toggle"
          role="switch"
          aria-checked={blends}
          onClick={() =>
            setFace({
              colour: OWN.id,
              hues: blends ? [face.hues[0]] : [face.hues[0], round(face.hues[0] + APART)],
            })
          }
        >
          Two colors
          <span className="yl-switch" data-on={blends || undefined} aria-hidden />
        </button>
      </div>
    </div>
  )
}
