/** When a message was sent or an answer ended, seen while the pointer is on it. */
import { useSyncExternalStore } from 'react'
import { CLOCK, plainYear, WORDS } from '../locale'

const clock = new Intl.DateTimeFormat(WORDS, CLOCK)
const weekday = new Intl.DateTimeFormat(WORDS, { weekday: 'short' })
const day = new Intl.DateTimeFormat(WORDS, { month: 'short', day: 'numeric' })
const dayOfYear = new Intl.DateTimeFormat(WORDS, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

const DAY_MS = 86_400_000

/** The calendar day a moment is on here, counted in days. */
export const dayOf = (at: number) => {
  const date = new Date(at)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

/** "10:12 AM", "Yesterday 10:12 AM", "Tue 10:12 AM", "Dec 12, 10:12 AM", "Dec 12 2025, 10:12 AM".
    `today` is the day it is now (`dayOf`). */
export function saidAt(at: number, today: number): string {
  const time = clock.format(at)
  const days = today - dayOf(at)
  if (days <= 0) return time
  if (days === 1) return `Yesterday ${time}`
  if (days < 7) return `${weekday.format(at)} ${time}`
  const sameYear = new Date(at).getFullYear() === new Date(today * DAY_MS).getUTCFullYear()
  return `${sameYear ? day.format(at) : plainYear(dayOfYear.format(at))}, ${time}`
}

// One clock for every message: a chat left open over midnight says "Yesterday" from then on.
const EVERY_MS = 60_000
const told = new Set<() => void>()
let timer: number | undefined
const tell = () => {
  for (const one of told) one()
}
function onDay(listener: () => void) {
  told.add(listener)
  timer ??= window.setInterval(tell, EVERY_MS)
  return () => {
    told.delete(listener)
    if (told.size) return
    clearInterval(timer)
    timer = undefined
  }
}
const thisDay = () => dayOf(Date.now())

/** Its place, and when it is seen, are in chat.css. Find passes over it (FindBar.tsx). */
export function SaidAt({ at }: { at: number | undefined }) {
  // The day is handed on, not asked for again below: the React compiler keeps the words until
  // something they are made from changes.
  const today = useSyncExternalStore(onDay, thisDay)
  if (!at) return null
  return (
    <span className="yl-said-at">
      <time dateTime={new Date(at).toISOString()}>{saidAt(at, today)}</time>
    </span>
  )
}
