/**
 * The pill of a mode beside the effort slider (Ultracode, Persistent): its name and a switch,
 * and the slider's hold gesture. Keep holding the slider's left edge and ink runs from it across
 * the gap into the pill; once the pill is full the mode flips, and the two snap apart: on, the
 * ink draws into the switch; off, it runs back through the neck into the slider. Let go early
 * and it all runs back.
 * The slider tells the pill when its edge is held (`hold`) and hears how far it has come.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { bezier, reducedMotion } from '../../pages/motion'
import '../../styles/mode-pill.css'
import type { Mode } from './modes'

/** An ordinary press or drag to the lowest level shows nothing of the gesture. */
const DWELL = 160
const CHARGE = 820
const DRAIN = 260
/** Turned off, the ink runs back through the neck, and the neck after it. */
const OUT = 360
const R = 16
/** The share of the hold in which the ink crosses the gap, before it enters the pill. */
const CROSS = 0.06
/** How far the pill leans towards the slider as it fills. */
const LEAN = 3
const RECOIL = 600
/** The neck thins until it parts, then its two ends draw back. */
const NECK_THIN = 80
const NECK_BACK = 130
const CONDENSE = { duration: 460, delay: 70, easing: 'cubic-bezier(0.3, 0, 0, 1)' }
/** The pill's switch: 24 by 14, 9px in from its right end. */
const SWITCH = { edge: 9, width: 24, round: 7 }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const n = (v: number) => Math.round(v * 100) / 100
const runOut = bezier(0.45, 0, 0.6, 1)

/** Steady under the finger, then it gives. */
const fillOf = (charge: number) => 0.6 * charge + 0.4 * charge ** 3

/** After the snap: thrown back from its lean, away from the slider, and settling. */
const recoilAt = (ms: number) => {
  const t = ms / 1000
  return ms >= RECOIL ? 0 : Math.exp(-9 * t) * (LEAN * Math.cos(21 * t) - 11 * Math.sin(21 * t))
}

/** The ink in the pill, `entered` 0 to 1: its front is the pill's own round end. */
function inkPath(width: number, entered: number) {
  const front = (1 - entered) * width
  const right = width + R + 1
  return `M${n(right)} 0H${n(front + R)}A${R} ${R} 0 0 0 ${n(front + R)} ${2 * R}H${n(right)}Z`
}

/** How far a round end has curved away `a` px above or below its middle. */
const curveAt = (a: number) => R - Math.sqrt(R * R - a * a)

/** The ink between the pill's right end (at `width`) and the slider's left one (at `edge`), in
    the pill's own pixels: a drop reaching over at first, then a neck. `broken` is the time since
    it began to break: it thins, parts, and each torn end draws back into its own side. */
function neckPath(width: number, edge: number, fill: number, broken: number) {
  /** The slider's side closes along its round end, so the ink never cuts into the thumb there. */
  const root = (a: number) => {
    const x = edge + curveAt(a) + 1
    return { x, close: `A${R} ${R} 0 0 1 ${n(x)} ${n(R - a)}Z` }
  }
  if (broken >= NECK_THIN) {
    const torn = (back: number, side: 1 | -1) => {
      const left = 1 - (broken - NECK_THIN) / back
      if (left <= 0) return ''
      const a = 9 * Math.sqrt(left)
      const reach = (edge - width) * 0.5 * left ** 2
      const foot = root(a)
      const [x, tip, close] =
        side < 0 ? [foot.x, edge - reach, foot.close] : [width - curveAt(a) - 1, width + reach, 'Z']
      const mid = x + (tip - x) * 0.45
      return (
        `M${n(x)} ${n(R - a)}Q${n(mid)} ${n(R - a * 0.2)} ${n(tip)} ${R}` +
        `Q${n(mid)} ${n(R + a * 0.2)} ${n(x)} ${n(R + a)}${close}`
      )
    }
    // The pill's end is gone before the ink it stands on draws away into the switch.
    return torn(NECK_BACK, -1) + torn(NECK_BACK * 0.4, 1)
  }
  const reach = clamp(fill / CROSS, 0, 1)
  const entered = Math.max(0, (fill - CROSS) / (1 - CROSS)) * width
  // Never taller than the ink's own round front where it meets the pill's edge.
  const lens = Math.sqrt(R * R - (R - Math.min(R, entered / 2)) ** 2)
  const a = clamp(lens, 2.5 * reach, 10)
  const { x: from, close } = root(a)
  if (reach < 1) {
    const tip = from - (from - width) * reach
    const mid = (from + tip) / 2
    return (
      `M${n(from)} ${n(R - a)}C${n(mid)} ${n(R - a)} ${n(tip)} ${n(R - a)} ${n(tip)} ${R}` +
      `C${n(tip)} ${n(R + a)} ${n(mid)} ${n(R + a)} ${n(from)} ${n(R + a)}${close}`
    )
  }
  const to = width - curveAt(a) - 0.5
  const waist = a * (0.5 + 0.35 * fill) * (1 - broken / NECK_THIN)
  const mid = (from + to) / 2
  const pull = 2 * waist - a
  return (
    `M${n(from)} ${n(R - a)}Q${n(mid)} ${n(R - pull)} ${n(to)} ${n(R - a)}` +
    `V${n(R + a)}Q${n(mid)} ${n(R + pull)} ${n(from)} ${n(R + a)}${close}`
  )
}

export type ModeHold = {
  /** The slider's left edge is held. */
  press: () => void
  /** It was let go, or the pointer moved off it. */
  release: () => void
}

type ModePillProps = {
  mode: Mode
  width: number
  gap: number
  /** Above the slider rather than beside it: no gap for the ink to cross. */
  stacked: boolean
  /** Room between the two when stacked. */
  above: number
  sliderWidth: number
  hold: Ref<ModeHold>
  /** How full the pill is while the edge is held, 0 to 1. */
  onFill: (fill: number) => void
  onFlip: () => void
}

export function ModePill(props: ModePillProps) {
  const { mode, width, gap, stacked, hold } = props
  const pill = useRef<HTMLButtonElement>(null)
  const ink = useRef<HTMLSpanElement>(null)
  const neck = useRef<SVGPathElement>(null)
  const ring = useRef<HTMLSpanElement>(null)
  const now = useRef(props)
  useLayoutEffect(() => {
    now.current = props
  })
  const run = useRef({
    held: false,
    since: 0,
    charge: 0,
    /** How fast the ink falls back once let go: it gathers speed. */
    fall: 0,
    last: 0,
    frame: 0,
    /** When it turned off and when the neck began to break; 0 for not. */
    out: 0,
    broke: 0,
    settling: undefined as Animation | undefined,
  })

  const paint = (time: number) => {
    const r = run.current
    const calm = reducedMotion()
    const { width: w, gap: g, stacked } = now.current
    const fill = r.out ? 1 - runOut(clamp((time - r.out) / OUT, 0, 1)) : fillOf(r.charge)
    const entered = Math.max(0, (fill - CROSS) / (1 - CROSS))
    const broken = r.broke ? time - r.broke : 0
    const lean = calm || stacked ? 0 : r.broke ? recoilAt(broken) : LEAN * fill
    if (pill.current) pill.current.style.transform = lean ? `translateX(${n(lean)}px)` : ''
    if (!r.settling && ink.current) {
      ink.current.style.visibility = entered > 0 ? 'visible' : 'hidden'
      ink.current.style.clipPath = `path("${inkPath(w, entered)}")`
    }
    const bridged = !calm && !stacked && (r.broke || fill > 0)
    neck.current?.setAttribute(
      'd',
      bridged ? neckPath(w, w + g - lean, r.broke ? 1 : fill, broken) : '',
    )
  }

  /** The ink has reached the switch, which now shows it itself. */
  const settle = () => {
    const r = run.current
    if (ink.current) ink.current.style.visibility = 'hidden'
    r.settling?.cancel()
    r.settling = undefined
  }

  /** Everything still settling from the last flip ends where it was going. */
  const rest = () => {
    settle()
    run.current.out = run.current.broke = 0
  }

  const flip = (time: number) => {
    const r = run.current
    const on = !now.current.mode.on
    r.held = false
    r.charge = 0
    // The level comes back first: a mode that runs in its place keeps it.
    now.current.onFlip()
    now.current.mode.set(on)
    if (!ink.current || reducedMotion()) return rest()
    if (!on) {
      r.out = time
      return
    }
    r.broke = time
    ink.current.style.visibility = 'visible'
    ink.current.style.clipPath = ''
    const { edge, round } = SWITCH
    const drawnIn = ink.current.animate(
      [
        { clipPath: `inset(0 round ${R}px)` },
        {
          clipPath: `inset(${edge}px ${edge}px ${edge}px ${now.current.width - edge - SWITCH.width}px round ${round}px)`,
          backgroundColor: 'var(--nd-text)',
        },
      ],
      { ...CONDENSE, fill: 'forwards' },
    )
    r.settling = drawnIn
    drawnIn.finished.then(
      () => {
        if (r.settling === drawnIn) settle()
      },
      () => undefined,
    )
    ring.current?.animate(
      [
        { boxShadow: '0 0 0 0 rgb(var(--yl-fg) / 26%)' },
        { boxShadow: '0 0 0 14px rgb(var(--yl-fg) / 0%)' },
      ],
      { duration: 620, easing: 'cubic-bezier(0.15, 0.7, 0.3, 1)' },
    )
    // The kick runs on through the slider's ticks, away from the pill.
    for (const tick of pill.current
      ?.closest('.nd-effort')
      ?.querySelectorAll<HTMLElement>('.nd-effort__tick') ?? [])
      tick.animate([{ scale: '1 1' }, { scale: '1.3 1.9', offset: 0.3 }, { scale: '1 1' }], {
        duration: 380,
        delay: 30 + parseFloat(tick.style.left) * 1.3,
        easing: 'ease-out',
      })
  }

  const step = (time: number) => {
    const r = run.current
    const dt = Math.min(32, time - r.last)
    r.last = time
    if (r.held) {
      r.fall = 0
      if (time - r.since >= DWELL) r.charge = Math.min(1, r.charge + dt / CHARGE)
    } else if (r.charge > 0) {
      r.fall = Math.min(3, r.fall + dt / 90)
      r.charge = Math.max(0, r.charge - (r.fall * dt) / DRAIN)
    }
    if (r.out && time - r.out >= OUT) r.out = 0
    if (r.broke && time - r.broke >= RECOIL) r.broke = 0
    if (r.held && r.charge > 0) now.current.onFill(fillOf(r.charge))
    if (r.charge >= 1) flip(time)
    paint(time)
    r.frame = r.held || r.charge > 0 || r.out || r.broke ? requestAnimationFrame(step) : 0
  }

  const kick = () => {
    const r = run.current
    if (r.frame) return
    r.last = performance.now()
    r.frame = requestAnimationFrame(step)
  }

  useImperativeHandle(hold, () => ({
    press: () => {
      const r = run.current
      if (r.held) return
      rest()
      r.held = true
      r.since = performance.now()
      kick()
    },
    release: () => {
      run.current.held = false
    },
  }))

  useEffect(() => {
    const r = run.current
    return () => {
      cancelAnimationFrame(r.frame)
      r.frame = 0
      r.held = false
    }
  }, [])

  return (
    <button
      ref={pill}
      type="button"
      role="switch"
      className="nd-effort__mode"
      aria-checked={mode.on}
      title={mode.description}
      style={
        stacked ? { width, right: 0, top: -props.above } : { width, right: props.sliderWidth + gap }
      }
      onClick={() => mode.set(!mode.on)}
    >
      <span ref={ring} className="nd-effort__mode-ring" aria-hidden />
      <span className="nd-effort__mode-name">{mode.name}</span>
      <span className="yl-switch" data-on={mode.on || undefined} aria-hidden />
      {/* The same face again in the ink's colours, uncovered as the ink runs over it. */}
      <span className="nd-effort__mode-well" aria-hidden>
        <span ref={ink} className="nd-effort__mode-ink">
          <span className="nd-effort__mode-inked" data-face={mode.name}>
            <span className="yl-switch" data-on={mode.on || undefined} />
          </span>
        </span>
      </span>
      <svg className="nd-effort__mode-neck" width={width} height={2 * R} aria-hidden>
        <path ref={neck} />
      </svg>
    </button>
  )
}
