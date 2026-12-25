/**
 * What was there last, for as long as the box it stands in takes to close (`.yl-acc`, 220 ms).
 * The cards over the chat box (the waiting messages, the goal, the check it works until) went
 * out of the box the moment they ended and left an empty one to fold: the card was gone in one
 * frame, and the room it had took a fifth of a second more. Now it folds away with its words.
 *
 * `now`: what is there, or nothing (null, undefined or an empty list). A list is the same one
 * while it holds the same things, so one made anew with every drawing is fine.
 */
import { useEffect, useState } from 'react'
import { reducedMotion } from '../pages/motion'

/** As long as the fold (desktop.css, `.yl-acc`). */
export const FOLD_MS = 220

const empty = (value: unknown) =>
  value === null || value === undefined || (Array.isArray(value) && value.length === 0)

const same = (a: unknown, b: unknown) =>
  Object.is(a, b) ||
  (Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((one, at) => Object.is(one, b[at])))

export function useLast<T>(now: T, ms = FOLD_MS): T {
  const [was, setWas] = useState<{ value: T } | null>(() => (empty(now) ? null : { value: now }))
  const gone = empty(now)
  if (!gone && !(was && same(now, was.value))) setWas({ value: now })
  // Only that it went starts the wait: an empty list made anew by each piece of an answer that
  // streams would start it over every time.
  const leaving = gone && was !== null
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setWas(null), reducedMotion() ? 0 : ms)
    return () => clearTimeout(timer)
  }, [leaving, ms])
  return gone && was ? was.value : now
}
