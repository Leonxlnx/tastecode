import { reducedMotion } from '../pages/motion'

const FOLLOW_MS = 70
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
    if (frame) {
      if (Math.abs(box.scrollTop - put) <= 2) return onFar?.(end() - box.scrollTop)
      cancelAnimationFrame(frame)
      frame = 0
    }
    const far = end() - box.scrollTop
    stuck = far < NEAR
    onFar?.(far)
  }
  const watch = new ResizeObserver(() => {
    if (!inner.querySelector('[data-stay]')) toEnd()
  })
  watch.observe(inner)
  watch.observe(box)
  box.addEventListener('scroll', onScroll, { passive: true })
  place(end())
  return {
    toEnd,
    hold: () => {
      stuck = false
      cancelAnimationFrame(frame)
      frame = 0
    },
    stop: () => {
      watch.disconnect()
      box.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    },
  }
}
