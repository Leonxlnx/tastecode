/**
 * A box as wide as what it says goes over to the width of what it says next. It has no width of
 * its own otherwise, so it follows its letters at once while those are changed.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { reducedMotion } from '../../pages/motion'

export function useWidthGlide(
  box: RefObject<HTMLElement | null>,
  says: string,
  /** How wide the box was while it said something else. */
  wideWith: (box: HTMLElement, says: string) => number,
  timing: (was: string, now: string) => KeyframeAnimationOptions,
) {
  const last = useRef(says)
  const running = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    const was = last.current
    last.current = says
    if (!el?.animate || was === says || reducedMotion()) return
    const width = () => parseFloat(getComputedStyle(el).width)
    const size = parseFloat(getComputedStyle(el).fontSize)
    const from = running.current?.playState === 'running' ? width() : wideWith(el, was)
    running.current?.cancel()
    const to = width()
    if (!(size > 0) || !(Math.abs(from - to) > 0.2)) return
    // In em: the size may change under way.
    const frames = [from, to].map((one) => ({ width: `${one / size}em` }))
    running.current = el.animate(frames, timing(was, says))
  })
}
