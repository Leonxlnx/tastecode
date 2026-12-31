/**
 * The clock of what runs beside a chat, in its row there and in the Tasks tool. The words around it
 * are features/work/words.ts.
 *
 * The clocks don't draw: one timer for all of them writes each one's text a second at a
 * time (only while the window is looked at), so a chat with helpers running doesn't render
 * anything for them as they go.
 *
 * Styles: styles/features/subagents.css (imported here, the one module both use).
 */
import { useLayoutEffect, useRef } from 'react'
import { took } from '../../chat/store'
import '../../styles/features/subagents.css'

const ticks = new Set<() => void>()
let clock: ReturnType<typeof setInterval> | undefined

/** One timer for every clock on screen, stopped when the last one goes. */
function onTick(listener: () => void): () => void {
  ticks.add(listener)
  clock ??= setInterval(() => {
    if (document.visibilityState === 'hidden') return
    for (const tick of ticks) tick()
  }, 1000)
  return () => {
    ticks.delete(listener)
    if (ticks.size > 0 || clock === undefined) return
    clearInterval(clock)
    clock = undefined
  }
}

/** How long since `since`, ticking: "8s", "1m 12s". `from`: says nothing before it has run
    this long. */
export function Clock({ since, from = 0 }: { since: number; from?: number }) {
  const text = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const draw = () => {
      const ms = Date.now() - since
      if (text.current) text.current.textContent = ms < from ? '' : took(ms)
    }
    draw()
    return onTick(draw)
  }, [since, from])
  return <span ref={text} className="f-subagents-clock" />
}
