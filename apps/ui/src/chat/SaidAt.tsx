/** When a message was sent or an answer ended, seen while the pointer is on it. */
import { useSyncExternalStore } from 'react'
import { clockWords, dateWords, daysSince, weekdayWords } from '../when'

/** "10:12 AM", "Yesterday 10:12 AM", "Tue 10:12 AM", "Dec 12, 10:12 AM", "Dec 12 2025, 10:12 AM".
    `today` is any moment of the day it is now. */
export function saidAt(at: number, today: number): string {
  const time = clockWords(at)
  const days = daysSince(at, today)
  if (days <= 0) return time
  if (days === 1) return `Yesterday ${time}`
  if (days < 7) return `${weekdayWords(at)} ${time}`
  return `${dateWords(at, today)}, ${time}`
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
/** Its first moment: the same number all day long. */
const thisDay = () => new Date().setHours(0, 0, 0, 0)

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
