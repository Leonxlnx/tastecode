/**
 * Effort, in the chat box's row (NewChat.tsx): the level as plain text with
 * a chevron, next to the model. Click it and the slider takes their place:
 * no card, just the slider, laid over the model and the level on the row's
 * own line, its right end where the level's was. It is measured one to one
 * from the reasoning-effort slider reference and worn in the accent orange.
 *
 * It grows out of the level: a pill the level's size that fades in and
 * runs out to the left to its full length, uncovering the fill and the
 * thumb as it goes, while the model and the level fade under it. Closing,
 * it draws back the same way, at the same speed, and they fade back in as
 * it clears them. While it's over the row, the row keeps the level it
 * opened on, so nothing moves about out of sight; a new level swaps in as
 * the slider starts to draw back, the model gliding over to make room in
 * plain view, and the slider draws back into where that level is going.
 *
 * The slider is a pill track with a tick at each level, each taller than
 * the last, and a fill that wraps a white thumb in a ring. The ticks show
 * through all three: grey on the track, darker in the fill, dark on the
 * thumb; the chosen level's tick takes the accent.
 *
 * Press the thumb (or anywhere on the track) and it stretches into a pill
 * while a tab pops up out of the track's top edge, one shape with it: the
 * model's version in bold and the level quieter, un-blurring in. Drag and
 * both follow; passing a tick, the level rolls over to the new one, up or
 * down with it, while the version glides to its new place and the tab
 * resizes round them. The label is cut to the tab's own outline, so
 * whatever is still moving, rolling or resizing, none of it shows outside
 * the tab. Near the track's ends the tab stops short and its
 * side tightens, so its foot stays on the track. Let go and the thumb
 * springs to the nearest level and back into a circle, and the tab sinks
 * back in. Click a level instead and the thumb travels there with the tab
 * riding along, sinking a beat after it arrives. Arrow keys, Home and End
 * do the same.
 *
 * The slider closes on a click elsewhere, Escape, or the window losing
 * focus or resizing. All its motion is springs in one frame loop that stops
 * when they settle. Styles: effort.css.
 */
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

/* Geometry, in CSS pixels, in the reference's proportions. */
/** The track, and its padding round the thumb. The first and last levels
    sit half its height in from the ends; the rest are spread between. */
const W = 220
const H = 32
const INSET = 3
/** The thumb: a circle at rest, a pill while held. */
const THUMB = 26
const THUMB_HELD = 33
/** The ticks: this tall at the first level, growing to this at the last. */
const TICK_MIN = 4.5
const TICK_MAX = 9.5
/** The tab's height above the track. */
const TAB_H = 20
/** How far a side of the tab runs out, top corner to foot; and at its tightest. */
const SIDE = 25
const SIDE_MIN = 15.5
/** How near the track's ends the tab's flat top, and its foot, may come. */
const TAB_EDGE = 24
const FOOT_EDGE = 8.5
/** The flat top is this much narrower than the label under it. */
const LABEL_TRIM = 5
/** The box over the track that the label is cut out of: taller than the tab,
    for when it springs a little past its height. */
const CLIP_H = 26
/** How long the tab stays up after a key press. */
const LINGER = 700
/** Growing out of the level: it eases off from rest, so it never jumps, runs,
    and lands long and soft. (Drawing back has its own curve: RETREAT.) */
const GLIDE_CURVE = [0.3, 0, 0, 1] as const
const GLIDE = { duration: 520, easing: `cubic-bezier(${GLIDE_CURVE.join(', ')})` }
const glide = bezier(...GLIDE_CURVE)
/** How long the slider takes to fade in as it starts to grow. */
const FADE_IN = 220
/** Drawing back into the level: it moves from the first frame (a close shouldn't hang)
    and lands soft, a little quicker than it grew. */
const RETREAT = { duration: 420, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
/** How quickly the slider's insides (fill, thumb, ticks, tab) go as it starts to close. */
const INSIDES_OUT = 120
/** Into the close, where the track starts to dissolve and the level to come back. */
const DISSOLVE_AT = 0.5
/** The shortest fade for a row item the slider sweeps over. */
const SWEEP_FADE_MIN = 60
/** The row's own hover transitions, kept alongside an opacity timing. */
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

/** Steps a spring on, in slices short enough to keep the stiff ones steady. */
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

/** How far into the glide (ms) the slider has grown through this share of its run. */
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

/** The row the trigger sits in (.nd-model): the model, the hairline and the level. */
const rowItems = (trigger: HTMLElement) =>
  [...(trigger.closest('.nd-model')?.children ?? [])] as HTMLElement[]

/**
 * Times the row's fade to the slider growing over it, just before it opens.
 * Each item goes while the slider's growing end sweeps across it, from where
 * it reaches the item's right edge to where it passes its left, so nothing
 * vanishes before it's covered. The level, under the slider from the start,
 * stays while the slider fades in over it, then goes. (Closing is the other
 * way round: see close.)
 */
function sweepOut(trigger: HTMLElement) {
  if (reducedMotion()) return
  const level = trigger.getBoundingClientRect()
  const right = level.right
  // The slider starts as a pill the level's width (at least its height).
  const from = clamp(level.width, H, W)
  const at = (reach: number) => glideTime((reach - from) / (W - from))
  for (const item of rowItems(trigger)) {
    const box = item.getBoundingClientRect()
    const near = right - box.right
    const far = right - box.left
    const [delay, duration] =
      // Within a pixel: the slider lands on whole pixels, the row on fractions.
      far <= from + 1 ? [FADE_IN, 1] : [at(near), Math.max(SWEEP_FADE_MIN, at(far) - at(near))]
    item.style.transition = `opacity ${duration}ms linear ${delay}ms, ${ROW_HOVER}`
  }
}

/** The trigger's width once its level has finished swapping in. SwapText
    sets the width it's easing to straight away, so swap that in for the
    width it has got to. */
function restingWidth(trigger: HTMLElement) {
  const now = trigger.getBoundingClientRect().width
  const swap = trigger.querySelector<HTMLElement>('.nd-swap')
  const to = swap ? parseFloat(swap.style.width) : NaN
  return swap && Number.isFinite(to) ? now - swap.getBoundingClientRect().width + to : now
}

/**
 * The track's top edge at x: how far it has dropped below its straight top
 * (not at all along the straight, then down round its rounded ends), and
 * which way it runs there, left to right, as a unit vector.
 */
function rim(x: number) {
  const r = H / 2
  const d = x < r ? x - r : x > W - r ? x - (W - r) : 0
  if (!d) return { y: 0, ux: 1, uy: 0 }
  const c = Math.sqrt(Math.max(0.01, r * r - d * d))
  return { y: r - c, ux: c / r, uy: d / r }
}

/**
 * The tab's outline, from its left foot up and over to its right foot. The
 * track's top edge is y = 0; up is negative. `xl` and `xr` are the ends of
 * its flat top, `rl` and `rr` how far each side runs out, `h` its height.
 * A side is one S: a concave sweep off the track, a lean, then a rounded
 * shoulder. Near an end a foot lands on the track's rounded end, so it
 * sets down on that curve and runs off along it, rather than stopping in
 * a flat ledge over the track's edge. Three uses: 'fill' closes it a
 * little way into the track, over the track's own edge; 'line' leaves it
 * open, for the hairline along it; 'clip' closes it along the track's edge
 * and sets it in the label's box (CLIP_H tall, its foot on the track), to
 * cut the label to the tab.
 */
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

/** Text that rolls when it changes: up when the level rises, down when it falls. */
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
  /** The model's version, in bold in the tab. */
  version: string
}

export function EffortPicker(props: EffortProps) {
  const { levels, value } = props
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  // Whether the slider is over the row: from opening until it starts to leave.
  const [covered, setCovered] = useState(false)
  const host = trigger.current?.closest('.nd') as HTMLElement | null | undefined
  // The level the row shows: while the slider is over it, the one it opened
  // on, so the row doesn't change width (and move the model) out of sight.
  const [opened, setOpened] = useState(value)
  const shown = covered ? opened : value
  // Which way the level last moved, so its label rises or falls with it.
  const moved = useRef({ value: shown, dir: 1 as 1 | -1 })
  if (moved.current.value !== shown)
    moved.current = { value: shown, dir: shown > moved.current.value ? 1 : -1 }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="nd-model__part nd-effort-trigger"
        aria-haspopup="dialog"
        aria-expanded={open || undefined}
        aria-label={`Effort: ${levels[value]}`}
        data-covered={covered || undefined}
        onClick={(e) => {
          sweepOut(e.currentTarget)
          setOpened(value)
          setOpen(true)
          setCovered(true)
        }}
      >
        <SwapText text={levels[shown]!} dir={moved.current.dir} />
        <ChevronIcon size={14} />
      </button>
      {open &&
        host &&
        trigger.current &&
        createPortal(
          <EffortPopup
            {...props}
            anchor={trigger.current}
            onLeaving={() => setCovered(false)}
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
    anchor: HTMLElement
    /** It has started to leave: the row can come back from under it. */
    onLeaving: () => void
    onClose: (focusBack: boolean) => void
  },
) {
  const { levels, value, onChange, anchor } = props
  const last = levels.length - 1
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
  /** Each level's label, measured. */
  const widths = useRef<number[]>(levels.map(() => 0))
  const closing = useRef(false)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  /** Whether the tab is up (or on its way). */
  const [shown, setShown] = useState(false)

  /** Half the tab's flat top, for a label this wide. */
  const halfTop = (labelWidth: number) => Math.max(0, labelWidth - LABEL_TRIM) / 2
  /** Where the tab's centre may go: its flat top clear of the track's ends. */
  const tabCentre = (x: number, labelWidth: number) => {
    const half = halfTop(labelWidth)
    return TAB_EDGE + half > W - TAB_EDGE - half
      ? W / 2
      : clamp(x, TAB_EDGE + half, W - TAB_EDGE - half)
  }

  // x and w: the thumb's centre and width; up: how far the tab is out (0–1);
  // cx and tw: the tab's centre and its label's width.
  const springs = useRef({
    x: spring(stopAt(value), 420, 30),
    w: spring(THUMB, 1400, 75),
    up: spring(0, 2200, 80),
    cx: spring(stopAt(value), 700, 48),
    tw: spring(0, 1200, 70),
  })
  const frame = useRef(0)
  const then = useRef(0)
  const held = useRef(false)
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
    // The thumb's ticks stay where the track's are while it slides over them.
    if (thumbTicks.current) thumbTicks.current.style.transform = `translateX(${n(-left)}px)`
    if (fill.current) fill.current.style.width = `${n(x + w / 2 + INSET)}px`

    const up = clamp(s.up.value, 0, 1.15)
    const half = halfTop(s.tw.value)
    const c = tabCentre(s.cx.value, s.tw.value)
    const xl = c - half
    const xr = c + half
    // Near an end, the side on that end tightens so its foot stays on the track.
    const rl = clamp(xl - FOOT_EDGE, SIDE_MIN, SIDE)
    const rr = clamp(W - FOOT_EDGE - xr, SIDE_MIN, SIDE)
    if (tab.current) tab.current.style.visibility = up < 0.02 ? 'hidden' : 'visible'
    tabFill.current?.setAttribute('d', tabOutline(xl, xr, rl, rr, up * TAB_H, 'fill'))
    tabLine.current?.setAttribute('d', tabOutline(xl, xr, rl, rr, up * TAB_H, 'line'))
    // The label only shows through the tab's own shape, as it is right now.
    if (labelClip.current) {
      labelClip.current.style.clipPath = `path("${tabOutline(xl, xr, rl, rr, up * TAB_H, 'clip')}")`
    }
    // The label rides the tab, leaning off a tightened side. It's set from
    // its left end, at the width the tab is springing through, so the
    // version glides to its new place while the level rolls beside it.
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

  /** Sinks the tab back into the track, slower than it came. */
  const lower = () => {
    window.clearTimeout(linger.current)
    const up = springs.current.up
    up.stiffness = 560
    up.damping = 46
    up.target = 0
    setShown(false)
    kick()
  }

  /** Pops the tab up; unless it's held, it sinks back after a beat. */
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

  /** The slider cut down to the pill it grows from: the level's own width, at its right end.
      The cut stands a pixel outside the track all round (its corners a pixel rounder, the
      track's shape grown by a pixel), so it never cuts into the track's own soft edge:
      lying right on it, the two edges' softening multiplied, and the frame the cut was
      dropped the track's ends drew a shade darker, a flick at the left end as it finished
      opening on a 100% screen (the user's report). */
  const pill = (width = anchor.offsetWidth) =>
    `inset(-1px -1px -1px ${n(clamp(W - width, 0, W - H) - 1)}px round ${H / 2 + 1}px)`
  const whole = `inset(-1px round ${H / 2 + 1}px)`

  /**
   * Closes back into the level. Its insides (the fill, the thumb, the ticks, the tab) go
   * first, so what draws back is the bare track, light as the level's own hover card.
   * The model and the hairline come back at once under it and it uncovers them as it
   * goes; then the track dissolves while the level fades back in under it, so the last
   * of it turns into the level's text. Unmounts when it's gone.
   */
  const close = (focusBack: boolean) => {
    if (closing.current) return
    closing.current = true
    const row = rowItems(anchor)
    const settle = Math.round(RETREAT.duration * (1 - DISSOLVE_AT))
    const wait = Math.round(RETREAT.duration * DISSOLVE_AT) - 40
    for (const item of row) {
      item.style.transition =
        item === anchor
          ? `opacity ${settle}ms ease ${wait}ms, ${ROW_HOVER}`
          : `opacity 0s, ${ROW_HOVER}`
    }
    // A level chosen meanwhile swaps in now, so the model glides over in view
    // rather than having moved unseen.
    flushSync(props.onLeaving)
    const done = () => {
      for (const item of row) item.style.transition = ''
      props.onClose(focusBack)
    }
    const box = panel.current
    if (!box || reducedMotion()) return done()
    for (const inside of box.querySelectorAll(
      '.nd-effort__tab, .nd-effort__label-clip, .nd-effort__track',
    )) {
      inside.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: INSIDES_OUT,
        easing: 'ease-out',
        fill: 'forwards',
      })
    }
    // Draw back into where the level is going, not where it is this frame.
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

  // Measure the labels and lay it over its trigger: right ends lined up, on
  // the row's centre line.
  useLayoutEffect(() => {
    const spans = [...(measure.current?.children ?? [])] as HTMLElement[]
    widths.current = spans.map((s) => s.offsetWidth)
    const s = springs.current
    s.tw.value = s.tw.target = widths.current[value] ?? 0
    s.cx.value = s.cx.target = tabCentre(stopAt(value), s.tw.value)
    paint()
    const at = anchor.getBoundingClientRect()
    setPlace({
      left: clamp(Math.round(at.right - W), 8, innerWidth - W - 8),
      top: Math.round(at.top + (at.height - H) / 2),
    })
    track.current?.focus({ preventScroll: true })
  }, [])

  // Grow out of the level: the pill fades in, then runs out to full length.
  useLayoutEffect(() => {
    const box = panel.current
    if (!place || !box || reducedMotion()) return
    box.animate([{ clipPath: pill() }, { clipPath: whole }], GLIDE)
    box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_IN, easing: 'ease-out' })
  }, [place])

  // A new level: the tab resizes to its label; the thumb springs to it unless held.
  useEffect(() => {
    const s = springs.current
    s.tw.target = widths.current[value] ?? 0
    if (!held.current) s.x.target = stopAt(value)
    kick()
  }, [value])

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
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', away)
    window.addEventListener('blur', away)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', away)
      window.removeEventListener('blur', away)
    }
  }, [anchor])

  const choose = (i: number) => {
    if (i === latest.current) return
    latest.current = i
    onChange(i)
  }

  const fromPointer = (clientX: number) => {
    const left = track.current?.getBoundingClientRect().left ?? 0
    return clamp(clientX - left, stopAt(0), stopAt(last))
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    // A pointer that's already gone can't be captured; the drag still starts.
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* not capturable */
    }
    held.current = true
    const s = springs.current
    s.w.target = THUMB_HELD
    s.x.target = fromPointer(e.clientX)
    choose(nearest(s.x.target))
    raise(true)
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!held.current) return
    if (!dragging) setDragging(true)
    const x = springs.current.x
    x.value = x.target = fromPointer(e.clientX)
    x.velocity = 0
    choose(nearest(x.value))
    kick()
  }

  const release = () => {
    if (!held.current) return
    held.current = false
    setDragging(false)
    const s = springs.current
    // Where the pointer is, not where the thumb has got to: a quick click on
    // a level lands on that level.
    const i = nearest(s.x.target)
    const far = Math.abs(s.x.value - stopAt(i)) > 2
    s.x.target = stopAt(i)
    s.w.target = THUMB
    choose(i)
    // Still on its way there: the tab rides along, and sinks a beat after.
    if (far) raise(false)
    else lower()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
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
    const next = clamp(keys[e.key]!, 0, last)
    choose(next)
    springs.current.x.target = stopAt(next)
    raise(false)
  }

  /** A tick at each level; `on` is the level whose tick takes the accent. */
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
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, opacity: 0 }}
    >
      <span ref={measure} className="nd-effort__measure" aria-hidden>
        {levels.map((level) => (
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
      >
        {/* The track's surface. */}
        <span className="nd-effort__bed" aria-hidden />
        {/* The tab: drawn over the track's top edge, under everything on it. */}
        <svg ref={tab} className="nd-effort__tab" width={W} height={H} aria-hidden>
          <path ref={tabFill} className="nd-effort__tab-fill" />
          <path ref={tabLine} className="nd-effort__tab-line" />
        </svg>
        {/* The label, cut to the tab's outline so it never shows outside it. */}
        <span ref={labelClip} className="nd-effort__label-clip" aria-hidden>
          <span ref={label} className="nd-effort__label">
            {/* The version stays; the level rolls over to the new one. */}
            <b>{props.version}</b> <Roll text={levels[value]!} index={value} />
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
          aria-valuetext={levels[value]}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onKeyDown={onKeyDown}
        >
          {ticks(value)}
          {/* The fill and the thumb carry their own ticks, so a tick changes
              colour exactly where their edges cross it. */}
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
    </div>
  )
}
