/**
 * The minutes as a counter shows them, on wheels. No limit follows the longest time, so it comes
 * up from under it.
 */
import { useState } from 'react'
import { Wheel } from '../wheels/Wheel'
import { MOST, type Wait } from './wait'

export function MinuteWheels({
  wait,
  ghost,
  fresh,
}: {
  wait: Wait
  /** Faint: the time from before, while nothing is typed yet. */
  ghost: boolean
  /** Its last digit was just typed. */
  fresh: boolean
}) {
  const minutes = wait ?? MOST
  const [last, setLast] = useState({ minutes, up: true })
  if (last.minutes !== minutes) setLast({ minutes, up: minutes > last.minutes })
  const tens = Math.floor(minutes / 10)
  return (
    <span
      className="f-wheels"
      data-none={wait === null || undefined}
      data-ghost={ghost || undefined}
      aria-hidden
    >
      <span className="f-wheels__digits">
        <Wheel digit={tens} up={last.up} gone={tens === 0} noNought />
        <Wheel digit={minutes % 10} up={last.up} fresh={fresh} />
      </span>
      <svg width="26" height="14" viewBox="0 0 26 14">
        <path d="M13 7C10.8 3.8 9 2 6.4 2a5 5 0 0 0 0 10C9 12 10.8 10.2 13 7s4-5 6.6-5a5 5 0 0 1 0 10C17 12 15.2 10.2 13 7Z" />
      </svg>
    </span>
  )
}
