/**
 * The letters' width and weight on one pad: across for the width, up for the weight, as its edges
 * say. Drag, press, or the arrow keys; a double click goes back to the start.
 */
import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { DEFAULT_FACE, WEIGHTS, WIDTHS } from './face'
import type { Letters } from './letters'

const share = (value: number, { min, max }: { min: number; max: number }) =>
  (value - min) / (max - min)
const at = (part: number, { min, max }: { min: number; max: number }) =>
  Math.round(min + (max - min) * Math.min(1, Math.max(0, part)))
/** How far the knob's middle stays inside the pad (home-edit.css). */
const EDGE = 14

const EDGES = [
  ['top', 'Bold'],
  ['bottom', 'Light'],
  ['left', 'Narrow'],
  ['right', 'Wide'],
] as const

export function LetterPad({
  width,
  weight,
  onChange,
}: Letters & { onChange: (letters: Letters) => void }) {
  const held = useRef(false)

  const take = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    onChange({
      width: at((e.clientX - box.left - EDGE) / (box.width - EDGE * 2), WIDTHS),
      weight: at(1 - (e.clientY - box.top - EDGE) / (box.height - EDGE * 2), WEIGHTS),
    })
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.shiftKey ? 4 : 1
    const [wide, heavy] =
      (
        {
          ArrowLeft: [-2, 0],
          ArrowRight: [2, 0],
          ArrowUp: [0, 25],
          ArrowDown: [0, -25],
        } as Record<string, [number, number]>
      )[e.key] ?? []
    if (wide === undefined || heavy === undefined) return
    e.preventDefault()
    onChange({
      width: Math.min(WIDTHS.max, Math.max(WIDTHS.min, width + wide * by)),
      weight: Math.min(WEIGHTS.max, Math.max(WEIGHTS.min, weight + heavy * by)),
    })
  }

  return (
    <div
      className="f-pad"
      role="slider"
      tabIndex={0}
      aria-label="Letters: width across, weight up"
      aria-valuemin={WEIGHTS.min}
      aria-valuemax={WEIGHTS.max}
      aria-valuenow={weight}
      aria-valuetext={`Width ${width} percent, weight ${weight}`}
      style={{ '--x': share(width, WIDTHS), '--y': 1 - share(weight, WEIGHTS) } as CSSProperties}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        held.current = true
        e.currentTarget.dataset['held'] = ''
        e.currentTarget.setPointerCapture(e.pointerId)
        take(e)
      }}
      onPointerMove={(e) => held.current && take(e)}
      onPointerUp={(e) => {
        held.current = false
        delete e.currentTarget.dataset['held']
      }}
      onPointerCancel={(e) => {
        held.current = false
        delete e.currentTarget.dataset['held']
      }}
      onDoubleClick={() => onChange({ width: DEFAULT_FACE.width, weight: DEFAULT_FACE.weight })}
      onKeyDown={onKeyDown}
    >
      {EDGES.map(([edge, says]) => (
        <span key={edge} className="f-pad__edge" data-edge={edge} aria-hidden>
          {says}
        </span>
      ))}
      <span className="f-pad__knob" />
    </div>
  )
}
