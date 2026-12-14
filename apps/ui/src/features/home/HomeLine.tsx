import { useEffect, useState } from 'react'
import { reducedMotion } from '../../pages/motion'
import '../../styles/features/home.css'

/** The one sentence over New chat's box (Sable's home asks the same). */
export const HOME_LINE = 'What are we building?'

/** New chat has shown in this window: the line arrives once, later visits find it there. */
let arrived = false

/**
 * The line above the chat box on New chat. Its place, and when it steps aside (the first-run
 * sheet is up, or the page is too low for it), are CSS's (styles/features/home.css), so the chat
 * box never moves for it.
 */
export function HomeLine() {
  const [arrive] = useState(() => !arrived && !reducedMotion())
  useEffect(() => {
    arrived = true
  }, [])
  return (
    <div className="f-home-line">
      <h1 className="f-home-line__text" data-arrive={arrive || undefined}>
        {HOME_LINE}
      </h1>
    </div>
  )
}
