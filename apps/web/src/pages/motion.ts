/**
 * Script-driven motion for the new design. Used where an animation moves
 * text: it's stepped by whole pixels from here, because the browser draws
 * text on whole pixels while boxes land on fractions, and anything moved by
 * fractions (or by a transform on its own layer) shudders or blurs until it
 * stops.
 */

/** A CSS cubic-bezier() as a function of progress (0–1). */
export function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) =>
    3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
  return (x: number) => {
    let lo = 0
    let hi = 1
    let t = x
    for (let i = 0; i < 24; i++) {
      t = (lo + hi) / 2
      if (at(x1, x2, t) < x) lo = t
      else hi = t
    }
    return at(y1, y2, t)
  }
}

/**
 * Runs a number from `from` to `to` over `duration` ms, calling onFrame
 * every frame (round there if it drives pixels) and onDone at the end.
 * Returns a cancel function that stops it where it is, without onDone.
 */
export function tween(
  from: number,
  to: number,
  duration: number,
  ease: (t: number) => number,
  onFrame: (value: number) => void,
  onDone?: () => void,
): () => void {
  const start = performance.now()
  let frame = 0
  const step = (now: number) => {
    const p = Math.min(1, Math.max(0, (now - start) / duration))
    onFrame(from + (to - from) * ease(p))
    if (p < 1) frame = requestAnimationFrame(step)
    else onDone?.()
  }
  onFrame(from)
  frame = requestAnimationFrame(step)
  return () => cancelAnimationFrame(frame)
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Web Animations keyframes that slide an element (by `translate`) from one
 * offset to another along an eased curve, in whole-pixel steps: each pixel
 * is reached at the moment the curve crosses it and held until the next,
 * so its text never sits between pixels. The browser runs it, no script per
 * frame. The curve must only rise (no overshoot).
 */
export function pixelSteps(
  axis: 'x' | 'y',
  from: number,
  to: number,
  ease: (t: number) => number,
): Keyframe[] {
  return stepFrames(from, to, ease, (v) => ({
    translate: axis === 'x' ? `${v}px 0px` : `0px ${v}px`,
  }))
}

/**
 * The same for any length: `frame` turns each whole-pixel value into a
 * keyframe (say, a height while a sheet resizes).
 */
export function stepFrames(
  from: number,
  to: number,
  ease: (t: number) => number,
  frame: (value: number) => Keyframe,
): Keyframe[] {
  const distance = Math.round(Math.abs(to - from))
  const direction = Math.sign(to - from)
  const hold = 'steps(1, end)'
  const frames: Keyframe[] = [{ ...frame(from), offset: 0, easing: hold }]
  for (let i = 1; i <= distance; i++) {
    frames.push({
      ...frame(from + direction * i),
      offset: inverse(ease, (i - 0.5) / distance),
      easing: hold,
    })
  }
  frames.push({ ...frame(to), offset: 1 })
  return frames
}

/** Where a rising curve reaches `y` (0–1). */
function inverse(ease: (t: number) => number, y: number) {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2
    if (ease(mid) < y) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}
