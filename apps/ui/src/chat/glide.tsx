/**
 * A block of a reply whose height can change all at once while the answer streams: a ```mermaid
 * block that becomes its diagram (the code card goes, the drawing comes, often hundreds of
 * pixels taller or shorter), a visual whose ghost becomes its drawing. Drawn as it is, the text
 * under it jumped by that much in one frame and the chat's newest line went under the chat box
 * (or, followed, the whole chat jumped).
 *
 * Here the block keeps its height as a number and walks it to the new one at most STEP pixels a
 * frame (what is past it clipped), and says each step it takes (`GREW`, bubbling) so the chat that
 * follows the end can move by the same amount in the same frame (follow.ts): the newest line
 * stays where it is and nothing moves more than a few pixels a frame. The first size, a change
 * of the column's width and reduced motion are taken at once. Nothing here runs per arriving
 * text: the observer fires when the block's own size changes, the steps only while it walks.
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { reducedMotion } from '../pages/motion'
import { GREW, walks } from './follow'

/** The most the blocks' heights change in one frame, all of them together (two diagrams that
    finish close together walk one after the other's step, not twice as fast). */
const STEP = 16
/** The frame the steps were last taken in, and what is left of STEP in it. */
let stepAt = -1
let left = 0

export function Glide({ of, children }: { of: 'visual' | 'code'; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = outer.current
    const body = inner.current
    if (!box || !body) return
    // The height the block shows, and the one it walks to; -1 before the first measure.
    let shown = -1
    let goal = 0
    let width = -1
    let frame = 0
    const show = (height: number) => {
      shown = height
      box.style.height = `${height}px`
    }
    const step = (now: number) => {
      frame = 0
      if (now !== stepAt) {
        stepAt = now
        // The chat that follows the end is far behind it: the walk waits (follow.ts).
        left = walks.held ? 0 : STEP
      }
      const was = shown
      const take = Math.min(Math.abs(goal - shown), left)
      left -= take
      show(shown + Math.sign(goal - shown) * take)
      if (shown !== goal) frame = requestAnimationFrame(step)
      if (shown !== was)
        box.dispatchEvent(new CustomEvent(GREW, { bubbles: true, detail: shown - was }))
    }
    const watch = new ResizeObserver(() => {
      const height = body.offsetHeight
      const across = body.offsetWidth
      goal = height
      if (shown < 0 || across !== width || reducedMotion()) {
        width = across
        cancelAnimationFrame(frame)
        frame = 0
        show(height)
        return
      }
      if (height === shown || frame) return
      frame = requestAnimationFrame(step)
    })
    watch.observe(body)
    return () => {
      watch.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  return (
    <div className="yl-glide" data-of={of} ref={outer}>
      <div ref={inner}>{children}</div>
    </div>
  )
}
