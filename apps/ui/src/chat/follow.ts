/**
 * Keeps a scroller at its end as what's in it grows, for a chat's column and the side
 * chat's thread. Something new at the end (a card, a message, a line of text) isn't jumped
 * to: the scroller glides after it, covering a share of what's left each frame, so
 * everything over it rides up instead of hopping (the user: the whole chat jumped whenever
 * something arrived). Scrolled away by the reader it lets go, and takes up again once
 * they're back near the end. While something in it asks it to stay (`data-stay`), it does.
 */
import { reducedMotion } from '../pages/motion'

/** How quickly it catches up: the time it takes to cover about two thirds of what's left. */
const FOLLOW_MS = 70
/** How near the end counts as at it. */
const NEAR = 48

export type Follower = {
  /** Brings the end into view. `anyway`: even if the reader had scrolled away. */
  toEnd: (anyway?: boolean) => void
  stop: () => void
}

export function followEnd(
  box: HTMLElement,
  inner: HTMLElement,
  /** Told how far from the end the reader has scrolled, as they do. */
  onFar?: (far: number) => void,
): Follower {
  let stuck = true
  let frame = 0
  // Its own place, between pixels: the scroller's is whole ones.
  let at = 0
  let last = 0
  let put = -1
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
    const passed = Math.min(64, Math.max(1, now - last))
    last = now
    place(at + gap * (1 - Math.exp(-passed / FOLLOW_MS)))
    frame = requestAnimationFrame(tick)
  }
  const toEnd = (anyway = false) => {
    if (anyway) stuck = true
    if (!stuck) return
    if (reducedMotion()) return place(end())
    if (frame) return
    at = box.scrollTop
    last = performance.now() - 16
    frame = requestAnimationFrame(tick)
  }
  const onScroll = () => {
    // Its own doing, on the way to the end: nothing to decide. Anything else is the
    // reader's (the wheel, the bar), and the glide lets go.
    if (frame) {
      if (Math.abs(box.scrollTop - put) <= 2) return onFar?.(end() - box.scrollTop)
      cancelAnimationFrame(frame)
      frame = 0
    }
    const far = end() - box.scrollTop
    stuck = far < NEAR
    onFar?.(far)
  }
  // Something in it that asks it to stay (`data-stay`: a message being edited) holds it where
  // it is: an edit card opening at the chat's end scrolled the whole chat up after it, and as
  // it closed the scroller snapped back down (the user's "gap jump").
  const watch = new ResizeObserver(() => {
    if (!inner.querySelector('[data-stay]')) toEnd()
  })
  watch.observe(inner)
  watch.observe(box)
  box.addEventListener('scroll', onScroll, { passive: true })
  // As it's opened it's simply at its end.
  place(end())
  return {
    toEnd,
    stop: () => {
      watch.disconnect()
      box.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    },
  }
}
