/**
 * The chat box grows and shrinks with what is typed in it: a line at a time, and from many lines
 * to one as a message is sent. It did so in one frame, and the chat above it jumped by as much.
 * Here the box around the field goes to its new height in a short glide. Looked at only when the
 * field's own height changes (a ResizeObserver), so typing within a line costs nothing.
 */
import { useLayoutEffect, type RefObject } from 'react'
import { keepViews } from '../../chat/follow'
import { reducedMotion } from '../../pages/motion'

/** A line more is there almost at once (it holds the caret); a box emptied takes a moment longer. */
const GROW_MS = 120
const SHRINK_MS = 240

export function useFieldGlide(field: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const text = field.current
    const box = text?.parentElement
    if (!text || !box) return
    let height = 0
    let width = 0
    let glide: Animation | undefined
    const watch = new ResizeObserver(() => {
      const from = glide?.playState === 'running' ? box.getBoundingClientRect().height : height
      const was = width
      height = text.offsetHeight
      width = text.offsetWidth
      // Its first size, one out of sight, or another width (the window, a panel): at once.
      if (!from || !height || was !== width || reducedMotion()) return glide?.cancel()
      if (Math.abs(from - height) < 1) return
      glide?.cancel()
      // `clip`, not `hidden`: the caret's line never scrolls the box meanwhile.
      glide = box.animate(
        [
          { height: `${from}px`, overflow: 'clip' },
          { height: `${height}px`, overflow: 'clip' },
        ],
        {
          duration: height > from ? GROW_MS : SHRINK_MS,
          // Emptied, it starts softly: with the curve of a line more, three quarters of the way
          // were gone in the first frames, which looked like a jump.
          easing:
            height > from ? 'cubic-bezier(0.25, 1, 0.5, 1)' : 'cubic-bezier(0.35, 0.3, 0.2, 1)',
        },
      )
      if (height < from) keepViews()
    })
    watch.observe(text)
    return () => {
      watch.disconnect()
      glide?.cancel()
    }
  }, [field])
}
