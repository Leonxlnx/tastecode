import { reducedMotion } from '../pages/motion'

/** A jump asked for (your message sent, a note under the box): the end is reached this quickly. */
const FOLLOW_MS = 70
/**
 * While an answer streams the column grows a line at a time, ahead of the text the reader is
 * shown (smooth.tsx lays it out as it lands and reveals it later). Easing to each new end made
 * the view move most of a line in a few frames and then stand still until the next one: steps
 * of up to a line and a half a frame where the text itself moves evenly. Instead the view moves
 * at a speed that follows how fast the end runs away (about the end's distance over GROW_MS, so it keeps a few pixels behind it),
 * and that speed changes smoothly (SPEED_MS), so a steady stream scrolls by a pixel or two
 * every frame and a pause eases to a stop.
 */
const GROW_MS = 150
const SPEED_MS = 140
/** A distance this many views long is not a line arriving: it is caught up as a jump. */
const FAR_VIEWS = 1.5
const NEAR = 48

export type Follower = {
  toEnd: (anyway?: boolean) => void
  /** Stops following the end now (the view was put somewhere else, navigator.ts), as a
      scroll away from it does. */
  hold: () => void
  stop: () => void
}

export function followEnd(
  box: HTMLElement,
  inner: HTMLElement,
  onFar?: (far: number) => void,
): Follower {
  let stuck = true
  let frame = 0
  let at = 0
  let last = 0
  let put = -1
  /** px per ms, while following a stream. */
  let speed = 0
  /** Following a jump asked for, not a stream: eased as before. */
  let jump = false
  // The end, as last laid out: read when the column's size changes (after layout, from the
  // ResizeObserver), never on a frame, which would lay the page out again mid-frame.
  let end = box.scrollHeight - box.clientHeight
  const measure = () => {
    end = box.scrollHeight - box.clientHeight
  }
  const place = (top: number) => {
    at = top
    put = Math.round(top)
    box.scrollTop = top
  }
  const tick = (now: number) => {
    frame = 0
    if (!stuck) return
    const gap = end - at
    const passed = Math.min(64, Math.max(1, now - last))
    last = now
    if (gap < 0.5) {
      jump = false
      return place(end)
    }
    if (jump || gap > box.clientHeight * FAR_VIEWS) {
      place(at + gap * (1 - Math.exp(-passed / FOLLOW_MS)))
    } else {
      speed += (gap / GROW_MS - speed) * (1 - Math.exp(-passed / SPEED_MS))
      place(at + Math.min(gap, Math.max(speed * passed, 0.05)))
    }
    frame = requestAnimationFrame(tick)
  }
  const start = () => {
    if (frame) return
    const now = performance.now()
    // A stream that carries on keeps its speed; one that starts again after a pause starts slow.
    if (now - last > 250) speed = 0
    at = box.scrollTop
    last = now - 16
    frame = requestAnimationFrame(tick)
  }
  const toEnd = (anyway = false) => {
    if (anyway) {
      stuck = true
      jump = true
    }
    if (!stuck) return
    measure()
    if (reducedMotion()) return place(end)
    start()
  }
  const onScroll = () => {
    if (frame) {
      if (Math.abs(box.scrollTop - put) <= 2) return onFar?.(end - box.scrollTop)
      cancelAnimationFrame(frame)
      frame = 0
      speed = 0
    }
    measure()
    const far = end - box.scrollTop
    stuck = far < NEAR
    onFar?.(far)
  }
  // A wheel turned up lets go at once: a smooth scroll's first event can move less than the
  // follower's own step and would otherwise be taken for it.
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY >= 0 || !stuck) return
    stuck = false
    speed = 0
    cancelAnimationFrame(frame)
    frame = 0
  }
  const watch = new ResizeObserver(() => {
    measure()
    if (!inner.querySelector('[data-stay]')) toEnd()
  })
  watch.observe(inner)
  watch.observe(box)
  box.addEventListener('scroll', onScroll, { passive: true })
  box.addEventListener('wheel', onWheel, { passive: true })
  place(end)
  return {
    toEnd,
    hold: () => {
      stuck = false
      speed = 0
      cancelAnimationFrame(frame)
      frame = 0
    },
    stop: () => {
      watch.disconnect()
      box.removeEventListener('scroll', onScroll)
      box.removeEventListener('wheel', onWheel)
      cancelAnimationFrame(frame)
    },
  }
}
