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
import { ModePill, type ModeHold } from '../features/agentset/ModePill'
import { useModeOf, type Mode } from '../features/agentset/modes'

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
const GLIDE_CURVE = [0.3, 0, 0, 1] as const
const GLIDE = { duration: 520, easing: `cubic-bezier(${GLIDE_CURVE.join(', ')})` }
const glide = bezier(...GLIDE_CURVE)
const FADE_IN = 220
const RETREAT = { duration: 420, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
const INSIDES_OUT = 120
const DISSOLVE_AT = 0.5
const SWEEP_FADE_MIN = 60
const MODE_W = 124
const MODE_GAP = 6
/** The pill above the slider: its height plus room for the level's tab. */
const STACK_GAP = TAB_H + 6
/** The open control keeps this far inside the chat box's edges. */
const BOX_GAP = 4
/** Holding within this of the slider's left end charges the mode's pill (ModePill). */
const HOLD_EDGE = 30
/** How much narrower the thumb gets, pressed against that end. */
const SQUEEZE = 12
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

function sweepOut(trigger: HTMLElement) {
  if (reducedMotion()) return 0
  let end = 0
  const level = trigger.getBoundingClientRect()
  const right = level.right
  const from = clamp(level.width, H, W)
  const at = (reach: number) => glideTime((reach - from) / (W - from))
  for (const item of rowItems(trigger)) {
    const box = item.getBoundingClientRect()
    const near = right - box.right
    const far = right - box.left
    const [delay, duration] =
      far <= from + 1 ? [FADE_IN, 1] : [at(near), Math.max(SWEEP_FADE_MIN, at(far) - at(near))]
    item.style.transition = `opacity ${duration}ms linear ${delay}ms, ${ROW_HOVER}`
    if (item !== trigger) end = Math.max(end, delay + duration)
  }
  return end
}

function rim(x: number) {
  const r = H / 2
  const d = x < r ? x - r : x > W - r ? x - (W - r) : 0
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
  use: 'fill' | 'line' | 'clip',
) {
  const kl = rl / SIDE
  const kr = rr / SIDE
  const foot = use === 'clip' ? CLIP_H : 0
  const y = (above: number) => n(foot - (above * h) / TAB_H)
  const x0 = xl - rl
  const x1 = xr + rr
  const a = rim(x0)
  const b = rim(x1)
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
  const named = (level: string, join: (mode: string) => string) =>
    mode?.on ? (mode.instead ? mode.name : join(mode.name)) : level
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [covered, setCovered] = useState(false)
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
        data-mode={mode?.on || undefined}
        onClick={(e) => {
          if (open) return
          const swept = sweepOut(e.currentTarget)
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
        <SwapText
          text={named(levels[shown]!, (name) => `${name} · ${levels[shown]}`)}
          dir={moved.current.dir}
          still={covered}
        />
        <ChevronIcon size={14} />
      </button>
      {open &&
        host &&
        trigger.current &&
        createPortal(
          <EffortPopup
            {...props}
            modeRow={mode}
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

function EffortPopup(
  props: EffortProps & {
    modeRow: Mode | undefined
    anchor: HTMLElement
    onLeaving: () => void
    onClose: (focusBack: boolean) => void
  },
) {
  const { levels, value, onChange, anchor } = props
  const last = levels.length - 1
  // A mode that runs in the level's place is on: there is no level, so the slider stands empty.
  const empty = !!props.modeRow?.instead && props.modeRow.on
  const step = (W - H) / Math.max(1, last)
  const stopAt = (i: number) => H / 2 + i * step
  const nearest = (x: number) => clamp(Math.round((x - H / 2) / step), 0, last)

  const panel = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const fill = useRef<HTMLSpanElement>(null)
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
    stacked?: boolean
    /** Under 1 in a chat box narrower than the slider: the whole control at a smaller scale. */
    k: number
  } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [shown, setShown] = useState(false)

  const halfTop = (labelWidth: number) => Math.max(0, labelWidth - LABEL_TRIM) / 2
  const tabCentre = (x: number, labelWidth: number) => {
    const half = halfTop(labelWidth)
    return TAB_EDGE + half > W - TAB_EDGE - half
      ? W / 2
      : clamp(x, TAB_EDGE + half, W - TAB_EDGE - half)
  }

  /** Where the thumb rests; out of sight in an empty slider, it waits at the pill's end. */
  const home = stopAt(empty ? 0 : value)
  const springs = useRef({
    x: spring(home, 420, 30),
    w: spring(THUMB, 1400, 75),
    up: spring(0, 2200, 80),
    cx: spring(home, 700, 48),
    tw: spring(0, 1200, 70),
  })
  const frame = useRef(0)
  const then = useRef(0)
  const held = useRef(false)
  // The hold on the left edge, for a mode beside the effort: the level it started from comes
  // back once the mode flips, so turning it on never costs the level you had.
  const modeHold = useRef<ModeHold>(null)
  const atEdge = useRef(false)
  const before = useRef(value)
  const [naming, setNaming] = useState(false)
  /** An empty slider is pressed: its thumb is up under the pointer. */
  const [pressed, setPressed] = useState(false)
  const modeWords = props.modeRow ? [props.modeRow.name, `${props.modeRow.name} off`] : []
  const modeWord = modeWords[props.modeRow?.on ? 1 : 0]
  const linger = useRef<number | undefined>(undefined)
  const latest = useRef(value)
  latest.current = value

  const thumbCentre = () => {
    const s = springs.current
    return clamp(s.x.value, INSET + s.w.value / 2, W - INSET - s.w.value / 2)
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
    if (fill.current) fill.current.style.width = `${n(x + w / 2 + INSET)}px`

    const up = clamp(s.up.value, 0, 1.15)
    const half = halfTop(s.tw.value)
    const c = tabCentre(s.cx.value, s.tw.value)
    const xl = c - half
    const xr = c + half
    const rl = clamp(xl - FOOT_EDGE, SIDE_MIN, SIDE)
    const rr = clamp(W - FOOT_EDGE - xr, SIDE_MIN, SIDE)
    if (tab.current) tab.current.style.visibility = up < 0.02 ? 'hidden' : 'visible'
    tabFill.current?.setAttribute('d', tabOutline(xl, xr, rl, rr, up * TAB_H, 'fill'))
    tabLine.current?.setAttribute('d', tabOutline(xl, xr, rl, rr, up * TAB_H, 'line'))
    if (labelClip.current) {
      labelClip.current.style.clipPath = `path("${tabOutline(xl, xr, rl, rr, up * TAB_H, 'clip')}")`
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
    `inset(-1px -1px -1px ${n(clamp(W - width / (place?.k ?? 1), 0, W - H) - 1)}px round ${H / 2 + 1}px)`
  const whole = `inset(-1px round ${H / 2 + 1}px)`

  const close = (focusBack: boolean) => {
    if (closing.current) return
    closing.current = true
    modeHold.current?.release()
    panel.current?.style.setProperty('pointer-events', 'none')
    const row = rowItems(anchor)
    const settle = Math.round(RETREAT.duration * (1 - DISSOLVE_AT))
    const wait = Math.round(RETREAT.duration * DISSOLVE_AT) - 40
    for (const item of row) {
      item.style.transition =
        item === anchor
          ? `opacity ${settle}ms ease ${wait}ms, ${ROW_HOVER}`
          : `opacity 0s, ${ROW_HOVER}`
    }
    uncover()
    flushSync(props.onLeaving)
    const done = () => {
      for (const item of row) item.style.transition = ''
      props.onClose(focusBack)
    }
    const box = panel.current
    if (!box || reducedMotion()) return done()
    for (const inside of box.querySelectorAll(
      '.nd-effort__tab, .nd-effort__label-clip, .nd-effort__track, .nd-effort__mode',
    )) {
      inside.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: INSIDES_OUT,
        easing: 'ease-out',
        fill: 'forwards',
      })
    }
    box.animate([{ clipPath: whole }, { clipPath: pill(restingWidth(anchor)) }], {
      ...RETREAT,
      fill: 'forwards',
    })
    box
      .animate([{ opacity: 1 }, { opacity: 1, offset: DISSOLVE_AT }, { opacity: 0 }], {
        duration: RETREAT.duration,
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
    // In a chat box too narrow for the pill beside the slider, it stands above the slider instead,
    // clear of the level's tab, so nothing leaves the box.
    const card = anchor.closest('.yl-chat')?.getBoundingClientRect()
    const stacked = !!props.modeRow && !!card && card.width < W + MODE_W + MODE_GAP + 16
    // Inside the chat box, never past its edges: a box narrower than the slider (a side panel
    // open in a narrow or zoomed window) shows the whole control smaller instead of cutting it.
    const k = card ? clamp((card.width - 2 * BOX_GAP) / W, 0.5, 1) : 1
    const wide = W * k
    const lo =
      Math.max(8, card ? card.left + BOX_GAP : 8) +
      (props.modeRow && !stacked ? MODE_W + MODE_GAP : 0)
    const hi = Math.min(innerWidth - 8, card ? card.right - BOX_GAP : innerWidth) - wide
    setPlace({
      stacked,
      k,
      // Room on the left for the mode's pill beside the slider, when the model offers one.
      left: Math.round(Math.max(lo, Math.min(hi, at.right - wide))),
      top: Math.round(at.top + (at.height - H * k) / 2),
    })
    track.current?.focus({ preventScroll: true })
  }, [])

  // Never half over another control: what the open control (the slider and the mode's pill) would
  // touch in the chat box, beyond the model row it replaces, is gone while it is open, as the
  // model row is (data-effort-covered); it comes back as the control closes.
  const under = useRef<HTMLElement[]>([])
  const uncover = () => {
    for (const one of under.current) one.removeAttribute('data-effort-under')
    under.current = []
  }
  useLayoutEffect(() => {
    if (!place) return
    const from = place.left - (props.modeRow && !place.stacked ? MODE_W + MODE_GAP : 0) - 4
    const to = place.left + W * place.k + 4
    const scope = anchor.closest<HTMLElement>('form, .yl-chat') ?? anchor.parentElement
    const row = anchor.closest('.nd-model')
    for (const one of scope?.querySelectorAll<HTMLElement>('button, [role="button"], a[href]') ??
      []) {
      if (row?.contains(one) || panel.current?.contains(one) || one.closest('[data-effort-under]'))
        continue
      const r = one.getBoundingClientRect()
      if (!r.width || r.right <= from || r.left >= to) continue
      const above = (place.stacked ? H + STACK_GAP : TAB_H) * place.k
      if (r.bottom <= place.top - above || r.top >= place.top + H * place.k) continue
      one.setAttribute('data-effort-under', '')
      under.current.push(one)
    }
    return uncover
  }, [place])

  useLayoutEffect(() => {
    const box = panel.current
    if (!place || !box || reducedMotion()) return
    box.animate([{ clipPath: pill() }, { clipPath: whole }], GLIDE)
    box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_IN, easing: 'ease-out' })
  }, [place])

  useEffect(() => {
    const s = springs.current
    const word = naming && props.modeRow?.on ? 1 : 0
    s.tw.target = widths.current[naming || empty ? levels.length + word : value] ?? 0
    if (!held.current) s.x.target = home
    kick()
  }, [value, naming, empty])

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

  const choose = (i: number) => {
    if ((i === latest.current && !empty) || closing.current) return
    latest.current = i
    onChange(i)
  }

  const fromPointer = (clientX: number) => {
    const left = track.current?.getBoundingClientRect().left ?? 0
    return clamp((clientX - left) / (place?.k ?? 1), stopAt(0), stopAt(last))
  }

  const inEdge = (clientX: number) => {
    const left = track.current?.getBoundingClientRect().left ?? 0
    return (clientX - left) / (place?.k ?? 1) <= HOLD_EDGE
  }

  const canHold = (clientX: number) => inEdge(clientX) && nearest(fromPointer(clientX)) === 0

  /** The level under the pointer. At an empty slider's left end it waits for the release: the
      press may be the hold that turns the mode off. */
  const chooseAt = (clientX: number) => {
    if (!empty || !canHold(clientX)) choose(nearest(fromPointer(clientX)))
  }

  const holdEdge = (clientX: number) => {
    atEdge.current = canHold(clientX)
    if (atEdge.current) return modeHold.current?.press()
    modeHold.current?.release()
    springs.current.w.target = THUMB_HELD
    setNaming(false)
  }

  const onModeFill = (fill: number) => {
    if (!held.current || !atEdge.current || closing.current) return
    const s = springs.current
    s.w.target = THUMB_HELD - SQUEEZE * fill
    s.x.target = INSET + s.w.target / 2
    setNaming(true)
    kick()
  }

  const onModeFlip = () => {
    held.current = false
    atEdge.current = false
    setDragging(false)
    setNaming(false)
    setPressed(false)
    const s = springs.current
    s.w.target = THUMB
    if (before.current !== latest.current) choose(before.current)
    if (props.modeRow?.instead && !props.modeRow.on) {
      // It takes the level's place: the thumb goes with the ink and the slider is left empty.
      s.x.target = stopAt(0)
    } else {
      s.x.target = stopAt(before.current)
      // Already on the lowest level, it has nowhere to fly back to: it hops off the edge instead.
      if (before.current === 0) s.x.velocity = 700
    }
    raise(false)
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || closing.current) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
    held.current = true
    before.current = latest.current
    const s = springs.current
    s.w.target = THUMB_HELD
    s.x.target = fromPointer(e.clientX)
    if (empty) {
      setPressed(true)
      s.x.value = s.x.target
    }
    chooseAt(e.clientX)
    raise(true)
    holdEdge(e.clientX)
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!held.current || closing.current) return
    if (!dragging) setDragging(true)
    // Pressed against the edge, the thumb stays there under a trembling hand.
    if (naming && inEdge(e.clientX)) return
    const x = springs.current.x
    x.value = x.target = fromPointer(e.clientX)
    x.velocity = 0
    chooseAt(e.clientX)
    holdEdge(e.clientX)
    kick()
  }

  const release = () => {
    if (!held.current) return
    // A hold to turn the mode off, let go early: it stays on.
    const kept = empty && atEdge.current && naming
    held.current = false
    atEdge.current = false
    modeHold.current?.release()
    setNaming(false)
    setDragging(false)
    setPressed(false)
    if (closing.current) return
    const s = springs.current
    if (kept) {
      s.w.target = THUMB
      s.x.target = stopAt(0)
      return lower()
    }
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

  return (
    <div
      ref={panel}
      className="nd-effort"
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
        style={{ width: W }}
        data-dragging={dragging || undefined}
        data-tab={shown || undefined}
        data-empty={(empty && !pressed) || undefined}
      >
        <span className="nd-effort__bed" aria-hidden />
        <svg ref={tab} className="nd-effort__tab" width={W} height={H} aria-hidden>
          <path ref={tabFill} className="nd-effort__tab-fill" />
          <path ref={tabLine} className="nd-effort__tab-line" />
        </svg>
        <span ref={labelClip} className="nd-effort__label-clip" aria-hidden>
          <span ref={label} className="nd-effort__label">
            <b>{props.version}</b>{' '}
            {/* While the edge is held it names what the hold turns on (or off). */}
            <Roll
              text={(naming ? modeWord : empty && modeWords[0]) || levels[value]!}
              index={naming || empty ? -1 : value}
            />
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
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onKeyDown={onKeyDown}
        >
          {ticks(empty ? undefined : value)}
          <span ref={fill} className="nd-effort__fill" aria-hidden>
            {ticks()}
          </span>
          <span ref={thumb} className="nd-effort__thumb" aria-hidden>
            <span ref={thumbTicks} className="nd-effort__thumb-ticks" style={{ width: W }}>
              {ticks()}
            </span>
          </span>
        </div>
      </div>
      {/* A mode the model offers beside its effort (Ultracode, Persistent): a pill of its own just left of
          the slider, on the same line (a row under it would fall off a chat box at the window's
          foot), its name and a switch, the agent's words as the tip; the level stays as chosen.
          Holding the slider's left edge flips it too (ModePill). */}
      {props.modeRow && (
        <ModePill
          mode={props.modeRow}
          width={MODE_W}
          gap={MODE_GAP}
          stacked={!!place?.stacked}
          above={H + STACK_GAP}
          sliderWidth={W}
          hold={modeHold}
          onFill={onModeFill}
          onFlip={onModeFlip}
        />
      )}
    </div>
  )
}
