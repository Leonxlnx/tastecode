/**
 * One colour of a theme: its name, a swatch and its value, which can be typed. Opened, a plane for
 * how light and how strong it is and a strip for the hue, beside the panel, so nothing in it moves.
 * Whatever is chosen is in the app at once.
 */
import { hex, parseColour } from '@harness/themes'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'

/** Hue 0-360, the rest 0-1. The hue is kept beside the colour: a grey has none of its own. */
type Hsv = { h: number; s: number; v: number }

function toHsv(colour: string, before?: Hsv): Hsv {
  const { r, g, b } = parseColour(colour) ?? { r: 0, g: 0, b: 0 }
  const v = Math.max(r, g, b)
  const d = v - Math.min(r, g, b)
  const s = v === 0 ? 0 : d / v
  if (d < 0.002) return { h: before?.h ?? 0, s: v === 0 ? (before?.s ?? 0) : s, v }
  const h = v === r ? (g - b) / d + (g < b ? 6 : 0) : v === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: h * 60, s, v }
}
function toHex({ h, s, v }: Hsv): string {
  const part = (n: number) => {
    const k = (n + h / 60) % 6
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
  }
  return hex({ r: part(5), g: part(3), b: part(1), a: 1 })
}
const halves = (left: string, right: string) => `linear-gradient(90deg, ${left} 50%, ${right} 50%)`
const unit = (value: number) => Math.min(1, Math.max(0, value))

export function ColourField({
  label,
  value,
  under,
  note,
  open,
  onOpen,
  onChange,
  onClear,
}: {
  label: string
  value: string
  /** What stands behind the words while this one is the light beside them: a band's flat part. */
  under?: string | undefined
  note?: ReactNode
  open: boolean
  onOpen: (open: boolean) => void
  onChange: (colour: string) => void
  /** Gives the colour back to the theme, which works it out; only for one somebody set. */
  onClear?: (() => void) | undefined
}) {
  const [typed, setTyped] = useState<string>()
  const field = useRef<HTMLDivElement>(null)
  const close = useRef(onOpen)
  useEffect(() => {
    close.current = onOpen
  })
  // A press anywhere else puts the picker away; on another colour, that one opens.
  useEffect(() => {
    if (!open) return
    const press = (e: globalThis.PointerEvent) => {
      if (!field.current?.contains(e.target as Node)) close.current(false)
    }
    document.addEventListener('pointerdown', press, true)
    return () => document.removeEventListener('pointerdown', press, true)
  }, [open])
  return (
    <div ref={field} className="yl-col" data-open={open || undefined}>
      <div className="yl-col__row">
        <button
          type="button"
          className="yl-col__head"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          <i
            className="yl-col__swatch"
            style={{ background: under ? halves(under, value) : value }}
            title={under && 'Behind the words, and its light'}
            aria-hidden
          />
          <span>{label}</span>
        </button>
        <input
          className="yl-col__value"
          aria-label={`${label} colour`}
          value={typed ?? value}
          spellCheck={false}
          autoComplete="off"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const text = e.currentTarget.value
            setTyped(text)
            const parsed = parseColour(/^[0-9a-f]{6}$/i.test(text) ? `#${text}` : text)
            // Three letters may be the start of six: only a whole colour is taken while typing.
            if (parsed && !/^#[0-9a-f]{3,5}$/i.test(text)) onChange(hex({ ...parsed, a: 1 }))
          }}
          onBlur={(e) => {
            const parsed = parseColour(e.currentTarget.value)
            if (typed !== undefined && parsed) onChange(hex({ ...parsed, a: 1 }))
            setTyped(undefined)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </div>
      {open && (
        <Beside anchor={field}>
          <Picker label={label} value={value} onChange={onChange} />
          {onClear && (
            <button type="button" className="yl-set__btn" data-soft="" onClick={onClear}>
              Back to default
            </button>
          )}
        </Beside>
      )}
      {note}
    </div>
  )
}

/** A card at the panel's left edge, as high as its colour and whole inside the window. */
function Beside({
  anchor,
  children,
}: {
  anchor: { current: HTMLElement | null }
  children: ReactNode
}) {
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const at = card.current
    const row = anchor.current?.getBoundingClientRect()
    if (!at || !row) return
    at.showPopover()
    const panel = anchor.current?.closest('.yl-tune')?.getBoundingClientRect() ?? row
    at.style.left = `${Math.max(8, panel.left - at.offsetWidth - 10)}px`
    at.style.top = `${Math.max(8, Math.min(row.top - 12, innerHeight - at.offsetHeight - 8))}px`
  }, [anchor])
  return (
    <div ref={card} popover="manual" className="yl-col__beside">
      {children}
    </div>
  )
}

function Picker({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (colour: string) => void
}) {
  const [kept, setKept] = useState(() => toHsv(value))
  // Undo, a typed value or another look changed it from outside: the plane follows.
  const at = toHex(kept) === value ? kept : toHsv(value, kept)
  const plane = useRef<HTMLDivElement>(null)
  const set = (next: Hsv) => {
    setKept(next)
    onChange(toHex(next))
  }
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = plane.current!.getBoundingClientRect()
    set({
      h: at.h,
      s: unit((e.clientX - box.left) / box.width),
      v: 1 - unit((e.clientY - box.top) / box.height),
    })
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.shiftKey ? 0.1 : 0.01
    const move = {
      ArrowLeft: [-by, 0],
      ArrowRight: [by, 0],
      ArrowUp: [0, by],
      ArrowDown: [0, -by],
    }[e.key]
    if (!move) return
    e.preventDefault()
    set({ h: at.h, s: unit(at.s + move[0]!), v: unit(at.v + move[1]!) })
  }
  return (
    <div className="yl-col__picker">
      <div
        ref={plane}
        className="yl-col__plane"
        style={{ '--col-hue': toHex({ h: at.h, s: 1, v: 1 }) } as CSSProperties}
        role="slider"
        tabIndex={0}
        aria-label={`${label}, how light and how strong`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(at.v * 100)}
        aria-valuetext={value}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          e.currentTarget.focus({ preventScroll: true })
          e.currentTarget.setPointerCapture(e.pointerId)
          point(e)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) point(e)
        }}
      >
        <i style={{ left: `${at.s * 100}%`, top: `${(1 - at.v) * 100}%`, background: value }} />
      </div>
      <input
        className="yl-col__hue"
        type="range"
        min={0}
        max={359}
        value={Math.round(at.h)}
        aria-label={`${label}, hue`}
        onChange={(e) => set({ ...at, h: Number(e.currentTarget.value) })}
      />
    </div>
  )
}
