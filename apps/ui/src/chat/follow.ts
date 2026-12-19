import { reducedMotion } from '../pages/motion'

const FOLLOW_MS = 70
const NEAR = 48
/** The most the follower's own glide moves the view in one frame while it follows arriving
    text (a long frame or a chunk of text laid out at once used to give a step of 45 px or more);
    a block walking to its height adds its own step (glide.tsx, 16 px). Not when it is sent to
    the end (`toEnd(true)`: Latest, a message sent), which glides there at the old pace. */
const STEP = 20

/**
 * A block of the column changed its height by `detail` pixels this frame on its way to a new
 * size (glide.tsx): the follower moves the view by as much in the same frame, so what is under
 * the block (the newest line) stays where it is.
 */
export const GREW = 'yl-grew'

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
  // Sent to the end (toEnd(true)): no cap on the step until it is near it.
  let rush = false
  // What blocks above the end grew since the last layout (GREW), and the box's height then.
  let grew = 0
  let tall = box.clientHeight
  const end = () => box.scrollHeight - box.clientHeight
  const place = (top: number) => {
    at = top
    put = Math.round(top)
    box.scrollTop = top
  }
  const tick = (now: number) => {
    frame = 0
    if (!stuck) return
    const gap = end() - at
    if (gap < 0.5) return place(end())
    // Near the end, it follows as it does arriving text.
    if (gap < 4 * STEP) rush = false
    const passed = Math.min(64, Math.max(1, now - last))
    last = now
    const move = gap * (1 - Math.exp(-passed / FOLLOW_MS))
    place(at + (rush ? move : Math.min(move, STEP)))
    frame = requestAnimationFrame(tick)
  }
  const toEnd = (anyway = false) => {
    if (anyway) stuck = rush = true
    if (!stuck) return
    if (reducedMotion()) return place(end())
    if (frame) return
    at = box.scrollTop
    last = performance.now() - 16
    frame = requestAnimationFrame(tick)
  }
  const onScroll = () => {
    if (frame) {
      if (Math.abs(box.scrollTop - put) <= 2) return onFar?.(end() - box.scrollTop)
      cancelAnimationFrame(frame)
      frame = 0
    }
    const far = end() - box.scrollTop
    stuck = far < NEAR
    if (!stuck) rush = false
    onFar?.(far)
  }
  const onGrew = (event: Event) => {
    grew += (event as CustomEvent<number>).detail
  }
  // After layout and before the frame is drawn: what moved the end without new text (a block
  // above it walking to its new height, the box getting shorter because the dock grew) is
  // followed in this same frame, so the newest line is never drawn under the chat box; new text
  // at the end is glided to.
  const watch = new ResizeObserver(() => {
    const now = box.clientHeight
    const shift = grew + Math.max(0, tall - now)
    grew = 0
    tall = now
    if (inner.querySelector('[data-stay]')) return
    if (stuck && shift > 0 && !reducedMotion())
      place(Math.min(end(), (frame ? at : box.scrollTop) + shift))
    toEnd()
  })
  watch.observe(inner)
  watch.observe(box)
  inner.addEventListener(GREW, onGrew)
  box.addEventListener('scroll', onScroll, { passive: true })
  place(end())
  return {
    toEnd,
    hold: () => {
      stuck = rush = false
      cancelAnimationFrame(frame)
      frame = 0
    },
    stop: () => {
      watch.disconnect()
      inner.removeEventListener(GREW, onGrew)
      box.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    },
  }
}
