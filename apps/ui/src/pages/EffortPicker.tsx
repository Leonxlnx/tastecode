import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import '../styles/effort.css'
import { bezier, reducedMotion } from './motion'
import { ChevronIcon } from './NavIcons'
import { SwapText } from './SwapText'
import { useShortcutCloses } from '../menuKeys'
import { ModeButton, ModeSeat, seatWidth } from '../features/agentset/ModeButton'
import { useModeOf, type Mode } from '../features/agentset/modes'
import { useTint, wornBy } from '../features/agentset/tint'

const W = 220
const H = 32
const INSET = 3
const THUMB = 26
const THUMB_HELD = 33
const TICK_MIN = 4.5
const TICK_MAX = 9.5
const TAB_H = 20
const SIDE = 25
const SIDE_MIN = 15.5
const TAB_EDGE = 24
const FOOT_EDGE = 8.5
const LABEL_TRIM = 5
const CLIP_H = 26
const LINGER = 700
/** A press this soon after the slider opened belongs to the double click that opened it. */
const DOUBLE_MS = 400
const GLIDE_CURVE = [0.3, 0, 0, 1] as const
const GLIDE = { duration: 520, easing: `cubic-bezier(${GLIDE_CURVE.join(', ')})` }
const glide = bezier(...GLIDE_CURVE)
const FADE_IN = 220
/** Under a mode's name the level goes in this, and the name comes once it has. */
const LEVEL_OUT = 90
const NAME_IN = { duration: 180, delay: 70, easing: 'ease-out', fill: 'backwards' } as const
const RETREAT = { duration: 420, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
const INSIDES_OUT = 120
const DISSOLVE_AT = 0.5
const SWEEP_FADE_MIN = 60
/** The levels' part of the track where a mode has the track's end. */
const LEVELS_W = 200
/** The thumb on its way between the levels and the mode's seat: one speed for place and width. */
const TRAVEL = { stiffness: 420, damping: 32 }
const REACH = { stiffness: 1400, damping: 75 }
/** A control hidden under the open slider comes back once the slider has drawn off it. */
const BACK = { duration: 220, delay: 140, easing: 'ease-out', fill: 'backwards' } as const
/** The open control keeps this far inside the chat box's edges. */
const BOX_GAP = 4
const ROW_HOVER = 'background-color var(--dur-hover) ease, color var(--dur-hover) ease'

type Spring = {
  value: number
  velocity: number
  target: number
  stiffness: number
  damping: number
}

const spring = (value: number, stiffness: number, damping: number): Spring => ({
  value,
  velocity: 0,
  target: value,
  stiffness,
  damping,
})

function advance(s: Spring, dt: number) {
  for (let left = dt; left > 0; left -= 0.004) {
    const h = Math.min(left, 0.004)
    s.velocity += (s.stiffness * (s.target - s.value) - s.damping * s.velocity) * h
    s.value += s.velocity * h
  }
}

const settled = (s: Spring) => Math.abs(s.target - s.value) < 0.005 && Math.abs(s.velocity) < 0.01
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const n = (v: number) => Math.round(v * 100) / 100

function glideTime(share: number) {
  if (share <= 0) return 0
  if (share >= 1) return GLIDE.duration
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (glide(mid) < share) lo = mid
    else hi = mid
  }
  return Math.round(GLIDE.duration * hi)
}

function restingWidth(trigger: HTMLElement) {
  const now = trigger.getBoundingClientRect().width
  const swap = trigger.querySelector<HTMLElement>('.nd-swap')
  const to = swap ? parseFloat(swap.style.width) : NaN
  return swap && Number.isFinite(to) ? now - swap.getBoundingClientRect().width + to : now
}

const rowItems = (trigger: HTMLElement) =>
  [...(trigger.closest('.nd-model')?.children ?? [])] as HTMLElement[]

function sweepOut(trigger: HTMLElement, full: number, seated: boolean) {
  if (reducedMotion()) return 0
  let end = 0
  const level = trigger.getBoundingClientRect()
  const right = level.right
  const from = clamp(level.width, H, full)
  const at = (reach: number) => glideTime((reach - from) / (full - from))
  for (const item of rowItems(trigger)) {
    const box = item.getBoundingClientRect()
    const near = right - box.right
    const far = right - box.left
    const [delay, duration] =
      // The level waits for the slider over it, except under a mode's name: it makes room first.
      far <= from + 1
        ? seated
          ? [0, LEVEL_OUT]
          : [FADE_IN, 1]
        : [at(near), Math.max(SWEEP_FADE_MIN, at(far) - at(near))]
    item.style.transition = `opacity ${duration}ms linear ${delay}ms, ${ROW_HOVER}`
    if (item !== trigger) end = Math.max(end, delay + duration)
  }
  return end
}

function rim(x: number, full: number) {
  const r = H / 2
  const d = x < r ? x - r : x > full - r ? x - (full - r) : 0
  if (!d) return { y: 0, ux: 1, uy: 0 }
  const c = Math.sqrt(Math.max(0.01, r * r - d * d))
  return { y: r - c, ux: c / r, uy: d / r }
}

function tabOutline(
  xl: number,
  xr: number,
  rl: number,
  rr: number,
  h: number,
  full: number,
  use: 'fill' | 'line' | 'clip',
) {
  const kl = rl / SIDE
  const kr = rr / SIDE
  const foot = use === 'clip' ? CLIP_H : 0
  const y = (above: number) => n(foot - (above * h) / TAB_H)
  const x0 = xl - rl
  const x1 = xr + rr
  const a = rim(x0, full)
  const b = rim(x1, full)
  const edge =
    `M${n(x0)} ${n(foot + a.y)}` +
    `C${n(x0 + 6.5 * kl * a.ux)} ${n(foot + a.y + 6.5 * kl * a.uy)} ${n(x0 + 11 * kl)} ${y(3)} ${n(x0 + 12.3 * kl)} ${y(7)}` +
    `C${n(x0 + 14.3 * kl)} ${y(13)} ${n(x0 + 17.5 * kl)} ${y(20)} ${n(xl)} ${y(20)}` +
    `H${n(xr)}` +
    `C${n(xr + 7.5 * kr)} ${y(20)} ${n(xr + 10.7 * kr)} ${y(13)} ${n(xr + 12.7 * kr)} ${y(7)}` +
    `C${n(xr + 14 * kr)} ${y(3)} ${n(x1 - 6.5 * kr * b.ux)} ${n(foot + b.y - 6.5 * kr * b.uy)} ${n(x1)} ${n(foot + b.y)}`
  if (use === 'line') return edge
  return use === 'clip' ? `${edge}Z` : `${edge}V${n(b.y + 1.5)}L${n(x0)} ${n(a.y + 1.5)}Z`
}

function Roll({ text, index }: { text: string; index: number }) {
  const [items, setItems] = useState([{ text, key: 0, dir: 0, out: false }])
  const last = useRef({ text, index, key: 0 })
  useLayoutEffect(() => {
    if (text === last.current.text) return
    const dir = index > last.current.index ? 1 : -1
    const key = last.current.key + 1
    last.current = { text, index, key }
    setItems((list) => [
      ...list.filter((i) => !i.out).map((i) => ({ ...i, dir, out: true })),
      { text, key, dir, out: false },
    ])
  }, [text, index])
  return (
    <span className="nd-roll">
      {items.map((item) => (
        <span
          key={item.key}
          className="nd-roll__item"
          data-dir={item.dir || undefined}
          data-out={item.out || undefined}
          onAnimationEnd={() => {
            if (item.out) setItems((list) => list.filter((i) => i.key !== item.key))
          }}
        >
          {item.text}
        </span>
      ))}
    </span>
  )
}

type EffortProps = {
  levels: string[]
  value: number
  onChange: (index: number) => void
  version: string
  /** The model's key, for a mode it offers beside its effort (Claude Code's Ultracode). */
  mode?: string
  /** A mode of the effort itself (Persistent), where no tier has that place. */
  effortMode?: Mode | undefined
}

export function EffortPicker(props: EffortProps) {
  const { levels, value } = props
  const mode = useModeOf(props.mode) ?? props.effortMode
  const tint = wornBy(props.mode, useTint())
  const named = (level: string, join: (mode: string) => string) =>
    mode?.on ? (mode.instead ? mode.name : join(mode.name)) : level
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [covered, setCovered] = useState(false)
  const [seat, setSeat] = useState(0)
  const host = trigger.current?.closest('.nd') as HTMLElement | null | undefined
  const [held, setHeld] = useState<number | null>(null)
  const holding = useRef<number | undefined>(undefined)
  const shown = held ?? value
  const moved = useRef({ value: shown, dir: 1 as 1 | -1 })
  if (moved.current.value !== shown)
    moved.current = { value: shown, dir: shown > moved.current.value ? 1 : -1 }
  // While the picker covers the trigger, the model row's parts fade (effort.css). The row is
  // marked itself: a `:has()` rule for this (`.nd-model:has(.nd-effort-trigger[data-covered])`)
  // made every DOM insertion anywhere on a long chat's page cost ~90 ms of style work, which a
  // streamed answer pays on every batch.
  useLayoutEffect(() => {
    const row = trigger.current?.closest('.nd-model')
    if (!row || !covered) return
    row.setAttribute('data-effort-covered', '')
    return () => row.removeAttribute('data-effort-covered')
  }, [covered])
  const words = named(levels[shown]!, (name) => `${name} · ${levels[shown]}`)
  const seatOf = () => (mode ? seatWidth(mode.name, trigger.current?.closest('.nd')) : 0)
  // A model can tell its mode while its slider is open (an agent's list just read).
  useLayoutEffect(() => {
    if (open) setSeat(seatOf())
  }, [mode?.name])

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="nd-model__part nd-effort-trigger"
        aria-haspopup="dialog"
        aria-expanded={open || undefined}
        aria-label={`Effort: ${named(levels[value]!, (name) => `${levels[value]}, ${name} on`)}`}
        data-covered={covered || undefined}
        title={words}
        data-mode={mode?.on || undefined}
        // In a narrow chat box the mode's name stays, the level after it goes (row-fit.ts).
        data-keep={mode?.on && !mode.instead ? mode.name.length : undefined}
        data-tint={tint}
        onClick={(e) => {
          if (open) return
          const room = seatOf()
          setSeat(room)
          const swept = sweepOut(e.currentTarget, trackOf(room).full, !!room)
          window.clearTimeout(holding.current)
          if (swept) {
            setHeld(value)
            holding.current = window.setTimeout(() => setHeld(null), swept + 20)
          }
          setOpen(true)
          setCovered(true)
        }}
      >
        {/* While the mode is on the chip says so, before the level it runs at (if any). */}
        <SwapText text={words} dir={moved.current.dir} still={covered} />
        <ChevronIcon size={14} />
      </button>
      {open &&
        host &&
        trigger.current &&
        createPortal(
          <EffortPopup
            {...props}
            modeRow={mode}
            seat={mode ? seat : 0}
            tint={tint}
            anchor={trigger.current}
            onLeaving={() => {
              window.clearTimeout(holding.current)
              setHeld(null)
              if (held === null) requestAnimationFrame(() => setCovered(false))
              else setCovered(false)
            }}
            onClose={(focusBack) => {
              setOpen(false)
              setCovered(false)
              if (focusBack) trigger.current?.focus({ preventScroll: true })
            }}
          />,
          host,
        )}
    </>
  )
}

/** The track's measures: the levels' part, and the whole of it with a mode's seat at its end. */
const trackOf = (seat: number) =>
  seat
    ? { levels: LEVELS_W, full: LEVELS_W + seat + 2 * INSET, seatAt: LEVELS_W + INSET }
    : { levels: W, full: W, seatAt: W }

function EffortPopup(
  props: EffortProps & {
    modeRow: Mode | undefined
    seat: number
    tint: string | undefined
    anchor: HTMLElement
    onLeaving: () => void
    onClose: (focusBack: boolean) => void
  },
) {
  const { levels, value, onChange, anchor, seat } = props
  const last = levels.length - 1
  const { levels: levelsW, full, seatAt } = trackOf(seat)
  // A mode that runs in the level's place is on: there is no level, and the thumb is on its name.
  const empty = !!props.modeRow?.instead && props.modeRow.on
  // One that runs beside the level is on: the rest of the track is filled too.
  const beside = !!props.modeRow?.on && !props.modeRow.instead
  const step = (levelsW - H) / Math.max(1, last)
  const stopAt = (i: number) => H / 2 + i * step
  const nearest = (x: number) => clamp(Math.round((x - H / 2) / step), 0, last)

  const panel = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const fill = useRef<HTMLSpanElement>(null)
  const over = useRef<HTMLSpanElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const thumbTicks = useRef<HTMLSpanElement>(null)
  const tab = useRef<SVGSVGElement>(null)
  const tabFill = useRef<SVGPathElement>(null)
  const tabLine = useRef<SVGPathElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const labelClip = useRef<HTMLSpanElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const widths = useRef<number[]>(levels.map(() => 0))
  const closing = useRef(false)
  const [place, setPlace] = useState<{
    left: number
    top: number
    /** Under 1 in a chat box narrower than the slider: the whole control at a smaller scale. */
    k: number
  } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [shown, setShown] = useState(false)
  const [lit, setLit] = useState(false)

  const halfTop = (labelWidth: number) => Math.max(0, labelWidth - LABEL_TRIM) / 2
  const tabCentre = (x: number, labelWidth: number) => {
    const half = halfTop(labelWidth)
    return TAB_EDGE + half > full - TAB_EDGE - half
      ? full / 2
      : clamp(x, TAB_EDGE + half, full - TAB_EDGE - half)
  }

  /** Where the thumb rests: on its level, or on the name of a mode in the level's place. */
  const home = empty ? seatAt + seat / 2 : stopAt(value)
  const wide = empty ? seat : THUMB
  const springs = useRef({
    x: spring(home, 420, 30),
    w: spring(wide, REACH.stiffness, REACH.damping),
    /** How far past the thumb the fill of a mode beside the level has run: all the way at 1. */
    past: spring(beside ? 1 : 0, 260, 31),
    up: spring(0, 2200, 80),
    cx: spring(home, 700, 48),
    tw: spring(0, 1200, 70),
  })
  const frame = useRef(0)
  const then = useRef(0)
  const held = useRef(false)
  /** The thumb is on a mode's name, or on its way there or back: it may leave the levels' part. */
  const away = useRef(empty)
  const modeWords = props.modeRow ? [props.modeRow.name] : []
  const linger = useRef<number | undefined>(undefined)
  const opened = useRef(false)
  const latest = useRef(value)
  latest.current = value

  const thumbCentre = () => {
    const s = springs.current
    const end = away.current ? full : levelsW
    return clamp(s.x.value, INSET + s.w.value / 2, end - INSET - s.w.value / 2)
  }

  const paint = () => {
    const s = springs.current
    const w = s.w.value
    const x = thumbCentre()
    const left = x - w / 2
    if (thumb.current) {
      thumb.current.style.width = `${n(w)}px`
      thumb.current.style.transform = `translateX(${n(left)}px)`
    }
    if (thumbTicks.current) thumbTicks.current.style.transform = `translateX(${n(-left)}px)`
    const filled = x + w / 2 + INSET
    if (fill.current) fill.current.style.width = `${n(filled)}px`
    if (over.current) {
      const past = clamp(s.past.value, 0, 1)
      over.current.style.width = `${n(filled + (full - filled) * past)}px`
      over.current.style.visibility = past < 0.002 ? 'hidden' : 'visible'
    }

    const up = clamp(s.up.value, 0, 1.15)
    const half = halfTop(s.tw.value)
    const c = tabCentre(s.cx.value, s.tw.value)
    const xl = c - half
    const xr = c + half
    const rl = clamp(xl - FOOT_EDGE, SIDE_MIN, SIDE)
    const rr = clamp(full - FOOT_EDGE - xr, SIDE_MIN, SIDE)
    if (tab.current) tab.current.style.visibility = up < 0.02 ? 'hidden' : 'visible'
    tabFill.current?.setAttribute('d', tabOutline(xl, xr, rl, rr, up * TAB_H, full, 'fill'))
    tabLine.current?.setAttribute('d', tabOutline(xl, xr, rl, rr, up * TAB_H, full, 'line'))
    if (labelClip.current) {
      labelClip.current.style.clipPath = `path("${tabOutline(xl, xr, rl, rr, up * TAB_H, full, 'clip')}")`
    }
    if (label.current) {
      const lx = c + (rr - rl) * 0.22 - s.tw.value / 2
      label.current.style.transform = `translate(${n(lx)}px, ${n((1 - Math.min(up, 1)) * 9)}px)`
    }
  }

  const tick = (now: number) => {
    const dt = Math.min(0.032, (now - then.current) / 1000)
    then.current = now
    const s = springs.current
    s.cx.target = tabCentre(thumbCentre(), s.tw.target)
    const all = Object.values(s)
    for (const one of all) advance(one, dt)
    paint()
    if (all.every(settled)) {
      for (const one of all) {
        one.value = one.target
        one.velocity = 0
      }
      away.current = s.x.value > levelsW
      paint()
      frame.current = 0
    } else frame.current = requestAnimationFrame(tick)
  }

  const kick = () => {
    if (reducedMotion()) {
      const s = springs.current
      s.x.value = s.x.target
      s.cx.target = tabCentre(thumbCentre(), s.tw.target)
      for (const one of Object.values(s)) {
        one.value = one.target
        one.velocity = 0
      }
      away.current = s.x.value > levelsW
      paint()
      return
    }
    if (frame.current) return
    then.current = performance.now()
    frame.current = requestAnimationFrame(tick)
  }

  const lower = () => {
    window.clearTimeout(linger.current)
    const up = springs.current.up
    up.stiffness = 560
    up.damping = 46
    up.target = 0
    setShown(false)
    kick()
  }

  const raise = (hold: boolean) => {
    window.clearTimeout(linger.current)
    const up = springs.current.up
    up.stiffness = 2200
    up.damping = 80
    up.target = 1
    setShown(true)
    if (!hold) linger.current = window.setTimeout(lower, LINGER)
    kick()
  }

  const pill = (width = anchor.getBoundingClientRect().width) =>
    `inset(-1px -1px -1px ${n(clamp(full - width / (place?.k ?? 1), 0, full - H) - 1)}px round ${H / 2 + 1}px)`
  const whole = `inset(-1px round ${H / 2 + 1}px)`

  const close = (focusBack: boolean) => {
    if (closing.current) return
    closing.current = true
    panel.current?.style.setProperty('pointer-events', 'none')
    const row = rowItems(anchor)
    // The level's tab stands outside what the retreat cuts to: where it is up, it goes first.
    const delay = springs.current.up.value > 0.02 ? INSIDES_OUT - 20 : 0
    const settle = Math.round(RETREAT.duration * (1 - DISSOLVE_AT))
    const wait = Math.round(RETREAT.duration * DISSOLVE_AT) - 40 + delay
    for (const item of row) {
      item.style.transition =
        item === anchor
          ? `opacity ${settle}ms ease ${wait}ms, ${ROW_HOVER}`
          : `opacity 0s, ${ROW_HOVER}`
    }
    uncover(true)
    flushSync(props.onLeaving)
    const done = () => {
      for (const item of row) item.style.transition = ''
      // It takes a moment to close: a click into the chat box meanwhile keeps the focus there.
      const at = document.activeElement
      const here = !at || at === document.body || panel.current?.contains(at) === true
      props.onClose(focusBack && here)
    }
    const box = panel.current
    if (!box || reducedMotion()) return done()
    for (const inside of box.querySelectorAll(
      '.nd-effort__tab, .nd-effort__label-clip, .nd-effort__track, .f-seat--track',
    )) {
      inside.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: INSIDES_OUT,
        easing: 'ease-out',
        fill: 'forwards',
      })
    }
    box.animate([{ clipPath: whole }, { clipPath: pill(restingWidth(anchor)) }], {
      ...RETREAT,
      delay,
      fill: 'forwards',
    })
    box
      .animate([{ opacity: 1 }, { opacity: 1, offset: DISSOLVE_AT }, { opacity: 0 }], {
        duration: RETREAT.duration,
        delay,
        easing: 'ease-in-out',
        fill: 'forwards',
      })
      .finished.catch(() => undefined)
      .then(done)
  }
  const closeRef = useRef(close)
  closeRef.current = close

  useLayoutEffect(() => {
    const spans = [...(measure.current?.children ?? [])] as HTMLElement[]
    widths.current = spans.map((s) => s.getBoundingClientRect().width)
    const s = springs.current
    s.tw.value = s.tw.target = widths.current[empty ? levels.length : value] ?? 0
    s.cx.value = s.cx.target = tabCentre(home, s.tw.value)
    paint()
    const at = anchor.getBoundingClientRect()
    const card = anchor.closest('.yl-chat')?.getBoundingClientRect()
    // Inside the chat box, never past its edges: a box narrower than the slider (a side panel
    // open in a narrow or zoomed window) shows the whole control smaller instead of cutting it.
    const k = card ? clamp((card.width - 2 * BOX_GAP) / full, 0.5, 1) : 1
    const room = full * k
    const lo = Math.max(8, card ? card.left + BOX_GAP : 8)
    const hi = Math.min(innerWidth - 8, card ? card.right - BOX_GAP : innerWidth) - room
    setPlace({
      k,
      left: Math.round(Math.max(lo, Math.min(hi, at.right - room))),
      top: Math.round(at.top + (at.height - H * k) / 2),
    })
    if (!opened.current) track.current?.focus({ preventScroll: true })
  }, [full])

  // Never half over another control: what the open slider would touch in the chat box, beyond the
  // model row it replaces, is gone while it is open, as the model row is (data-effort-covered); it
  // comes back as the slider closes.
  const under = useRef<HTMLElement[]>([])
  const uncover = (back = false) => {
    for (const one of under.current) {
      one.removeAttribute('data-effort-under')
      if (back && !reducedMotion()) one.animate([{ opacity: 0 }, { opacity: 1 }], BACK)
    }
    under.current = []
  }
  useLayoutEffect(() => {
    if (!place) return
    const from = place.left - 4
    const to = place.left + full * place.k + 4
    const scope = anchor.closest<HTMLElement>('form, .yl-chat') ?? anchor.parentElement
    const row = anchor.closest('.nd-model')
    for (const one of scope?.querySelectorAll<HTMLElement>('button, [role="button"], a[href]') ??
      []) {
      if (row?.contains(one) || panel.current?.contains(one) || one.closest('[data-effort-under]'))
        continue
      const r = one.getBoundingClientRect()
      if (!r.width || r.right <= from || r.left >= to) continue
      if (r.bottom <= place.top - TAB_H * place.k || r.top >= place.top + H * place.k) continue
      one.setAttribute('data-effort-under', '')
      under.current.push(one)
    }
    return () => uncover()
  }, [place])

  useLayoutEffect(() => {
    const box = panel.current
    if (!place || !box || opened.current) return
    opened.current = true
    if (reducedMotion()) return
    box.animate([{ clipPath: pill() }, { clipPath: whole }], GLIDE)
    box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_IN, easing: 'ease-out' })
    for (const name of box.querySelectorAll('.f-seat'))
      name.animate([{ opacity: 0 }, { opacity: 1 }], NAME_IN)
  }, [place])

  useEffect(() => {
    const s = springs.current
    s.tw.target = widths.current[empty ? levels.length : value] ?? 0
    s.past.target = beside ? 1 : 0
    if (!held.current) {
      if (empty || away.current) {
        away.current = true
        Object.assign(s.w, TRAVEL)
      }
      s.x.target = home
      s.w.target = wide
    }
    kick()
  }, [value, empty, beside, full])

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      frame.current = 0
      window.clearTimeout(linger.current)
    },
    [],
  )

  useEffect(() => {
    const onPointer = (e: globalThis.PointerEvent) => {
      const target = e.target as Node | null
      if (target && (panel.current?.contains(target) || anchor.contains(target))) return
      closeRef.current(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeRef.current(true)
    }
    const away = () => closeRef.current(false)
    document.addEventListener('pointerdown', onPointer, true)
    // Before React's own keys: the Escape that closes this is spent when the chat around it
    // hears it, or it stopped the agent as well.
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', away)
    window.addEventListener('blur', away)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', away)
      window.removeEventListener('blur', away)
    }
  }, [anchor])
  useShortcutCloses(true, panel, { current: anchor }, () => closeRef.current(false))

  const openedAt = useRef(0)
  useEffect(() => {
    openedAt.current = performance.now()
  }, [])
  const tooSoon = () => performance.now() - openedAt.current < DOUBLE_MS

  const choose = (i: number) => {
    if ((i === latest.current && !empty) || closing.current) return
    latest.current = i
    onChange(i)
  }

  const fromPointer = (clientX: number) => {
    const left = track.current?.getBoundingClientRect().left ?? 0
    return clamp((clientX - left) / (place?.k ?? 1), stopAt(0), stopAt(last))
  }

  /** The level under the pointer. */
  const chooseAt = (clientX: number) => choose(nearest(fromPointer(clientX)))

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || closing.current) return
    e.preventDefault()
    if (tooSoon()) return
    e.currentTarget.focus({ preventScroll: true })
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
    held.current = true
    const s = springs.current
    if (!away.current) Object.assign(s.w, REACH)
    s.w.target = THUMB_HELD
    s.x.target = fromPointer(e.clientX)
    chooseAt(e.clientX)
    raise(true)
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!held.current || closing.current) return
    if (!dragging) setDragging(true)
    const x = springs.current.x
    x.value = x.target = fromPointer(e.clientX)
    x.velocity = 0
    chooseAt(e.clientX)
    kick()
  }

  const release = () => {
    if (!held.current) return
    held.current = false
    setDragging(false)
    if (closing.current) return
    const s = springs.current
    const i = nearest(s.x.target)
    const far = Math.abs(s.x.value - stopAt(i)) > 2
    s.x.target = stopAt(i)
    s.w.target = THUMB
    choose(i)
    if (far) raise(false)
    else lower()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (closing.current) return
    const now = latest.current
    const keys: Record<string, number> = {
      ArrowLeft: now - 1,
      ArrowDown: now - 1,
      PageDown: now - 1,
      ArrowRight: now + 1,
      ArrowUp: now + 1,
      PageUp: now + 1,
      Home: 0,
      End: last,
    }
    if (!(e.key in keys)) return
    e.preventDefault()
    e.stopPropagation()
    // The first arrow in an empty slider brings its level back.
    const next = empty && e.key !== 'Home' && e.key !== 'End' ? now : clamp(keys[e.key]!, 0, last)
    choose(next)
    springs.current.x.target = stopAt(next)
    raise(false)
  }

  const ticks = (on?: number) =>
    levels.map((_, i) => (
      <span
        key={i}
        className="nd-effort__tick"
        data-on={i === on || undefined}
        style={{
          left: stopAt(i),
          height: TICK_MIN + (i / Math.max(1, last)) * (TICK_MAX - TICK_MIN),
        }}
      />
    ))

  /** The mode's name at the track's end, in the ink of the layer it is on. */
  const onSeat = (kind?: string) =>
    props.modeRow && <ModeSeat name={props.modeRow.name} left={seatAt} width={seat} kind={kind} />

  return (
    <div
      ref={panel}
      className="nd-effort"
      data-tint={props.tint}
      role="dialog"
      aria-label="Effort"
      style={
        place
          ? {
              left: place.left,
              top: place.top,
              ...(place.k < 1 ? { transform: `scale(${place.k})`, transformOrigin: '0 0' } : null),
            }
          : { left: 0, top: 0, opacity: 0 }
      }
    >
      <span ref={measure} className="nd-effort__measure" aria-hidden>
        {[...levels, ...modeWords].map((level) => (
          <span key={level}>
            <b>{props.version}</b> {level}
          </span>
        ))}
      </span>
      <div
        className="nd-effort__slider"
        style={{ width: full }}
        data-dragging={dragging || undefined}
        data-tab={shown || undefined}
        data-empty={empty || undefined}
        data-lit={lit || undefined}
        data-more={(props.modeRow?.on && !props.modeRow.instead) || undefined}
      >
        <span className="nd-effort__bed" aria-hidden />
        {onSeat('f-seat--track')}
        <svg ref={tab} className="nd-effort__tab" width={full} height={H} aria-hidden>
          <path ref={tabFill} className="nd-effort__tab-fill" />
          <path ref={tabLine} className="nd-effort__tab-line" />
        </svg>
        <span ref={labelClip} className="nd-effort__label-clip" aria-hidden>
          <span ref={label} className="nd-effort__label">
            <b>{props.version}</b>{' '}
            <Roll text={(empty && modeWords[0]) || levels[value]!} index={empty ? -1 : value} />
          </span>
        </span>
        <div
          ref={track}
          className="nd-effort__track"
          role="slider"
          tabIndex={0}
          aria-label="Effort"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={value}
          aria-valuetext={empty ? props.modeRow!.name : levels[value]}
          style={{ right: full - levelsW }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onKeyDown={onKeyDown}
        >
          {ticks(empty ? undefined : value)}
          {props.modeRow && !props.modeRow.instead && (
            <span ref={over} className="nd-effort__fill f-past" aria-hidden>
              {ticks()}
              {onSeat()}
            </span>
          )}
          <span ref={fill} className="nd-effort__fill" aria-hidden>
            {ticks()}
            {onSeat()}
          </span>
          <span ref={thumb} className="nd-effort__thumb" aria-hidden>
            <span ref={thumbTicks} className="nd-effort__thumb-ticks" style={{ width: full }}>
              {ticks()}
              {onSeat()}
            </span>
          </span>
        </div>
      </div>
      {props.modeRow && (
        <ModeButton
          mode={props.modeRow}
          left={seatAt}
          width={seat}
          onLit={setLit}
          tooSoon={tooSoon}
        />
      )}
    </div>
  )
}
