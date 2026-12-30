/**
 * Words in dots, as a print has them: each dot is as large as there is ink in its place. The dots
 * of one phrase travel to their places in the next, from the left, and give way to the pointer.
 *
 * Drawn on a canvas, in its own `color` and in its text's size: everything here is in em, so a
 * change of size only draws it larger. The frame loop runs only while something moves.
 */
import { useEffect, useRef } from 'react'
import { reducedMotion } from '../../pages/motion'
import { edited, lettersOn, type DrawnLetters } from './letters'

/** From one dot to the next. */
const PITCH = 0.052
/** Room for an "Å" over the line the letters stand on, and for a "Ç" under it. */
const ROWS = 27
const ROWS_UNDER = 6.72
const TALL = ROWS * PITCH
/** Room beside the widest phrase, for dots on their way. */
const SIDE = 0.8
/** Samples to a dot's side. */
const FINE = 4
/** How far around the pointer the dots give way, and how much at most. */
const REACH = 0.47
const PUSH = 0.08

/** x, y and radius of each, by column from the left; x from the middle. */
type Dots = Float32Array<ArrayBuffer>
const NONE: Dots = new Float32Array(0)

let sheet: CanvasRenderingContext2D | null | undefined

function dotsOf(text: string, letters: DrawnLetters): Dots {
  if (!text) return NONE
  sheet ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!sheet) return NONE
  const px = FINE / PITCH
  const by = lettersOn(sheet, px, letters)
  const cols = Math.ceil((sheet.measureText(text).width * by) / FINE / 2) * 2 + 4
  const [w, h] = [cols * FINE, ROWS * FINE]
  Object.assign(sheet.canvas, { width: w, height: h })
  lettersOn(sheet, px, letters)
  sheet.textAlign = 'center'
  sheet.setTransform(by, 0, 0, 1, w / 2, (ROWS - ROWS_UNDER) * FINE)
  sheet.fillText(text, 0, 0)
  const { data } = sheet.getImageData(0, 0, w, h)
  const dots: number[] = []
  for (let col = 0; col < cols; col++)
    for (let row = 0; row < ROWS; row++) {
      let ink = 0
      for (let y = row * FINE; y < (row + 1) * FINE; y++)
        for (let x = col * FINE; x < (col + 1) * FINE; x++) ink += data[(y * w + x) * 4 + 3]!
      ink /= 255 * FINE * FINE
      // By its area; a trace of ink is no dot.
      if (ink >= 0.17)
        dots.push((col + 0.5 - cols / 2) * PITCH, (row + 0.5) * PITCH, (Math.sqrt(ink) * PITCH) / 2)
    }
  return new Float32Array(dots)
}

/** The same for a dot each time, and different for its neighbours. */
const chance = (i: number) => {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2)

type Way = 'come' | 'go' | 'travel' | 'typed'
const LONG: Record<Way, { wave: number; turn: number }> = {
  come: { wave: 260, turn: 380 },
  go: { wave: 80, turn: 190 },
  travel: { wave: 300, turn: 560 },
  typed: { wave: 0, turn: 200 },
}

/** Moves the dots of a canvas: `show` says which are to stand there, `busy` has them ripple. */
function dotsOn(el: HTMLCanvasElement, zone: HTMLElement) {
  const ctx = el.getContext('2d')
  let what = ''
  let letters: DrawnLetters | null = null
  /** The letters on their way to those: the pad's knob can jump. */
  let shown = { width: 0, weight: 0 }
  let from = NONE
  let to = NONE
  let now = NONE
  let way: Way | null = null
  let began = 0
  let busy = false
  let frame = 0
  let scale = 0
  const at = { x: 0, y: 0, toX: 0, toY: 0, on: 0, toOn: 0 }

  /** Its colour, or the two that run over its width with what is between them (home.css). */
  const inkNow = () => {
    const {
      borderLeftColor: from,
      borderTopColor: middle,
      borderRightColor: to,
    } = getComputedStyle(el)
    if (from === to || !ctx) return from
    const half = Math.max(0.5, el.width / scale / 2 - SIDE)
    const blend = ctx.createLinearGradient(-half, 0, half, 0)
    blend.addColorStop(0, from)
    blend.addColorStop(0.5, middle)
    blend.addColorStop(1, to)
    return blend
  }

  const paint = (time: number) => {
    if (!ctx || !scale) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, el.width, el.height)
    ctx.setTransform(scale, 0, 0, scale, el.width / 2, 0)
    ctx.fillStyle = inkNow()
    ctx.beginPath()
    const least = 0.3 / scale
    for (let i = 0; i < now.length; i += 3) {
      let [x, y, r] = [now[i]!, now[i + 1]!, now[i + 2]!]
      if (busy) r *= 0.74 + 0.26 * Math.sin(time / 260 - x * 2.4 - y)
      if (r < least) continue
      if (at.on > 0.004) {
        const [dx, dy] = [x - at.x, y - at.y]
        const far = Math.hypot(dx, dy)
        if (far < REACH && far > 0.0001) {
          const near = (1 - far / REACH) ** 2 * at.on
          x += (dx / far) * near * PUSH
          y += (dy / far) * near * PUSH
          r *= 1 - near * 0.45
        }
      }
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, Math.PI * 2)
    }
    ctx.fill()
  }

  /** Each dot's place on its way; whether one is still under way. */
  const travel = (time: number) => {
    if (!way) return false
    began ||= time
    const { wave, turn } = LONG[way]
    const gone = time - began
    const half = Math.max(0.5, Math.abs(to[0] ?? 0), Math.abs(from[0] ?? 0))
    for (let i = 0; i < now.length; i += 3) {
      const own = chance(i)
      const x = to[i]!
      // From the middle where they come, from the left where they travel.
      const place = way === 'come' ? Math.abs(x) / half : (x + half) / half / 2
      const wait = way === 'go' ? own : place * 0.8 + own * 0.2
      const t = ease(Math.min(1, Math.max(0, (gone - wait * wave) / turn)))
      const off = way === 'travel' ? Math.sin(Math.PI * t) : 0
      now[i] = from[i]! + (x - from[i]!) * t
      now[i + 1] = from[i + 1]! + (to[i + 1]! - from[i + 1]!) * t + off * (own - 0.5) * 0.34
      now[i + 2] = (from[i + 2]! + (to[i + 2]! - from[i + 2]!) * t) * (1 - off * 0.3)
    }
    if (gone < wave + turn) return true
    now = dotsOf(what, { ...letters!, ...shown })
    way = null
    return false
  }

  const step = (time: number) => {
    let moves = travel(time)
    if (!way && letters && (shown.width !== letters.width || shown.weight !== letters.weight)) {
      const [wide, heavy] = [letters.width - shown.width, letters.weight - shown.weight]
      shown =
        Math.abs(wide) < 0.4 && Math.abs(heavy) < 4
          ? { width: letters.width, weight: letters.weight }
          : { width: shown.width + wide * 0.34, weight: shown.weight + heavy * 0.34 }
      now = dotsOf(what, { ...letters, ...shown })
      moves = true
    }
    at.on += (at.toOn - at.on) * 0.14
    at.x += (at.toX - at.x) * 0.24
    at.y += (at.toY - at.y) * 0.24
    if (Math.abs(at.toOn - at.on) < 0.004) at.on = at.toOn
    paint(time)
    const follows =
      at.on !== at.toOn || (at.on > 0 && Math.hypot(at.toX - at.x, at.toY - at.y) > 0.001)
    frame = moves || follows || busy ? requestAnimationFrame(step) : 0
  }
  const run = () => {
    if (!frame) frame = requestAnimationFrame(step)
  }

  /** Every dot there is goes to one there will be, in their order from the left. */
  const go = (next: Dots, how: Way) => {
    if (how === 'come') {
      to = next
      from = next.map((one, i) => (i % 3 === 2 ? 0 : one))
    } else if (how === 'go') {
      from = now.slice()
      to = now.map((one, i) => (i % 3 === 2 ? 0 : one))
    } else {
      const [had, has] = [now.length / 3, next.length / 3]
      const all = Math.max(had, has)
      const matched = (dots: Dots, own: number) => {
        const each = new Float32Array(all * 3)
        for (let i = 0; i < all; i++) {
          const k = Math.floor((i * own) / all) * 3
          each.set(dots.subarray(k, k + 3), i * 3)
        }
        return each
      }
      from = matched(now, had)
      to = matched(next, has)
    }
    now = from.slice()
    way = how
    began = 0
    run()
  }

  const sized = new ResizeObserver(([entry]) => {
    const px = entry?.devicePixelContentBoxSize?.[0]
    const [w, h] = px
      ? [px.inlineSize, px.blockSize]
      : [el.clientWidth, el.clientHeight].map((one) => Math.round(one * devicePixelRatio))
    if (!w || !h) return
    if (el.width !== w || el.height !== h) Object.assign(el, { width: w, height: h })
    scale = h / TALL
    paint(performance.now())
  })
  try {
    sized.observe(el, { box: 'device-pixel-content-box' })
  } catch {
    sized.observe(el)
  }
  // Its colour goes over with the page's: each step of that ends a transition here (home.css).
  const onColour = () => {
    if (!frame) paint(performance.now())
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || reducedMotion()) return
    const box = el.getBoundingClientRect()
    const em = box.height / TALL
    if (!em) return
    at.toX = (e.clientX - box.left - box.width / 2) / em
    at.toY = (e.clientY - box.top) / em
    if (at.on < 0.01) [at.x, at.y] = [at.toX, at.toY]
    at.toOn = 1
    run()
  }
  const onLeave = () => {
    at.toOn = 0
    run()
  }
  el.addEventListener('transitionend', onColour)
  zone.addEventListener('pointermove', onMove)
  zone.addEventListener('pointerleave', onLeave)

  return {
    show(text: string, own: DrawnLetters, ripples: boolean) {
      const was = what
      const first = !letters
      what = text
      letters = own
      busy = ripples && !reducedMotion()
      if (busy) run()
      if (reducedMotion() || first || !(was || text)) {
        shown = { width: own.width, weight: own.weight }
        now = dotsOf(text, own)
        way = null
        paint(performance.now())
        return
      }
      // Only its letters changed: they go over by themselves.
      if (was === text) return run()
      if (!text) return go(NONE, 'go')
      const next = dotsOf(text, { ...own, ...shown })
      go(next, !was ? 'come' : edited(was, text) ? 'typed' : 'travel')
    },
    end() {
      cancelAnimationFrame(frame)
      sized.disconnect()
      el.removeEventListener('transitionend', onColour)
      zone.removeEventListener('pointermove', onMove)
      zone.removeEventListener('pointerleave', onLeave)
    },
  }
}

export function DotsFace({
  held,
  text,
  letters,
  widest,
  busy = false,
}: {
  /** Not to be seen, yet or any more. */
  held: boolean
  text: string
  letters: DrawnLetters
  /** Its widest phrase, in em. */
  widest: number
  /** Something is being made: they ripple. */
  busy?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const dots = useRef<ReturnType<typeof dotsOn> | null>(null)
  const { width, weight, family } = letters

  useEffect(() => {
    const zone = canvas.current?.closest<HTMLElement>('.f-home-line')
    if (!canvas.current || !zone) return
    dots.current = dotsOn(canvas.current, zone)
    return () => {
      dots.current?.end()
      dots.current = null
    }
  }, [])
  useEffect(() => {
    dots.current?.show(held ? '' : text, { width, weight, family }, busy)
  }, [held, text, width, weight, family, busy])

  return (
    <canvas
      ref={canvas}
      className="f-dots"
      style={{ width: `${widest + SIDE * 2}em`, height: `${TALL}em`, marginInline: `${-SIDE}em` }}
    />
  )
}
