import { reducedMotion } from '../pages/motion'

/** A jump asked for (your message sent, a note under the box): the end is reached this quickly. */
const FOLLOW_MS = 70
/**
 * While an answer streams the column grows a line at a time, laid out as it lands and shown
 * by the reveal clock (reveal-clock.ts) at least LAG_MIN_MS (100 ms) later. Easing to each new
 * end moved most of a line in a few frames, then crept (steps up to a line and a half a frame);
 * a slower glide kept the view so far behind that the newest shown words sat under the chat
 * box. So the follower starts the moment the column grows and glides at an even speed that
 * closes the new distance within CLOSE_MS, before the reveal gets there: what is shown is
 * always in view, and content that shows at once (a table's lines, a visual, a tool row) is
 * reached as fast as it appears, in proportion to its height.
 */
const CLOSE_MS = 70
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
  /** px per ms of the glide under way. */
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
  /** The glide covers what is left within CLOSE_MS, never slower than it already goes. */
  const aim = () => {
    speed = Math.max(speed, (end - at) / CLOSE_MS)
  }
  const tick = (now: number) => {
    frame = 0
    if (!stuck) return
    const gap = end - at
    const passed = Math.min(64, Math.max(1, now - last))
    last = now
    if (gap < 0.5) {
      jump = false
      speed = 0
      return place(end)
    }
    if (jump || gap > box.clientHeight * FAR_VIEWS) {
      place(at + gap * (1 - Math.exp(-passed / FOLLOW_MS)))
    } else {
      aim()
      place(at + Math.min(gap, speed * passed))
    }
    frame = requestAnimationFrame(tick)
  }
  const start = () => {
    if (frame) return
    at = box.scrollTop
    // The column grew in this frame: the first step is the next frame's.
    last = performance.now()
    speed = 0
    aim()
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
    if (frame) aim()
    else start()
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
