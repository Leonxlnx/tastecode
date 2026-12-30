/**
 * When something was, or will be, in the few words a list has room for. One set of words for
 * every list: "now", "2m", "3h", "Yesterday", "Tue", "Dec 12". Days are the calendar's own, so
 * midnight, New Year and the days the clocks change need nothing extra. `now` is always handed
 * in: the list that draws the words keeps it fresh.
 */
import { CLOCK, plainYear, WORDS } from './locale'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** After midnight the evening before is still told in hours for this long. */
const EVENING = 6 * HOUR
/** From here on a date alone could be read as the one still to come this year. */
const YEAR_SAID = 300

const clock = new Intl.DateTimeFormat(WORDS, CLOCK)
const weekday = new Intl.DateTimeFormat(WORDS, { weekday: 'short' })
const day = new Intl.DateTimeFormat(WORDS, { month: 'short', day: 'numeric' })
const dayOfYear = new Intl.DateTimeFormat(WORDS, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

/** The last moment a date can be; one counted in nanoseconds is far past it. */
const LAST = 8.64e15
/** Some agents leave a time out: no words then, and no error that takes the page with it. */
const said = (format: Intl.DateTimeFormat, at: number) =>
  Math.abs(at) <= LAST ? format.format(at) : ''

const dayNumber = (time: number) => {
  const date = new Date(time)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY
}

/** Calendar days from `at` to `now`: 0 today, 1 yesterday, -1 tomorrow. */
export const daysSince = (at: number, now: number) => dayNumber(now) - dayNumber(at)

/** "Dec 12", and "Dec 12 2025" where the day alone would leave the year open. */
export const dateWords = (at: number, now: number) =>
  Math.abs(daysSince(at, now)) < YEAR_SAID ? said(day, at) : plainYear(said(dayOfYear, at))

/** "14:05" or "2:05 PM", as this person's computer has it. */
export const clockWords = (at: number) => said(clock, at)

/** "Tue". */
export const weekdayWords = (at: number) => said(weekday, at)

/**
 * "now", "2m", "3h", "Yesterday", "Tue", "Dec 12": how old something is, at a row's end. Whole
 * minutes and hours that have passed, never rounded up. A moment ahead (a clock that was set
 * back, another device's) is "now"; one more than a day ahead says its date.
 */
export function age(at: number, now: number): string {
  const past = now - at
  if (past <= -DAY) return dateWords(at, now)
  if (past < MINUTE) return 'now'
  if (past < HOUR) return `${Math.floor(past / MINUTE)}m`
  const days = daysSince(at, now)
  if (days === 0 || past < EVENING) return `${Math.floor(past / HOUR)}h`
  if (days === 1) return 'Yesterday'
  return days < 7 ? said(weekday, at) : dateWords(at, now)
}

/**
 * "now", "2m", "3h", "1d", "2w", "3mo", "1y": the same in a column as narrow as the sidebar, where
 * a day's name or a date would cut the name beside it. The day itself is in the row's hint
 * (`dayAndTime`).
 */
export function shortAge(at: number, now: number): string {
  const days = daysSince(at, now)
  if (!Number.isFinite(days)) return ''
  const past = now - at
  if (past < MINUTE) return 'now'
  if (past < HOUR) return `${Math.floor(past / MINUTE)}m`
  if (past < DAY) return `${Math.floor(past / HOUR)}h`
  if (days < 7) return `${days}d`
  if (days < 30) return `${Math.floor(days / 7)}w`
  if (days < 365) return `${Math.min(11, Math.floor(days / 30))}mo`
  return `${Math.floor(days / 365)}y`
}

/** The same under a heading that names the day already: "23:10" in place of "Yesterday". */
export function ageInDay(at: number, now: number): string {
  const words = age(at, now)
  return words === 'Yesterday' ? clockWords(at) : words
}

/** The same in a sentence: "just now", "2m ago", "yesterday", "on Tue", "on Dec 12". */
export function ago(at: number, now: number): string {
  const words = age(at, now)
  if (!words) return ''
  if (words === 'now') return 'just now'
  if (words === 'Yesterday') return 'yesterday'
  return /^\d/.test(words) ? `${words} ago` : `on ${words}`
}

const NEAR: Record<number, string> = { [-1]: 'tomorrow', 0: 'today', 1: 'yesterday' }

/** "today at 14:05", "yesterday at 9:30", "tomorrow at 9:00", "Tue at 9:00", "Dec 18 at 9:00". */
export function dayAndTime(at: number, now: number): string {
  const days = daysSince(at, now)
  const name = NEAR[days] ?? (Math.abs(days) < 7 ? said(weekday, at) : dateWords(at, now))
  return name && `${name} at ${clockWords(at)}`
}

/** The day over a day's rows: "Today", "Yesterday", "Tue, Dec 22". */
export function dayHead(at: number, now: number): string {
  const days = daysSince(at, now)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const name = said(weekday, at)
  return name && `${name}, ${dateWords(at, now)}`
}

export const SPANS = ['Today', 'Yesterday', 'Previous 7 days', 'Earlier'] as const

/** Which part of a long list something stands in. */
export function spanOf(at: number, now: number): (typeof SPANS)[number] {
  const days = daysSince(at, now)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return days <= 7 ? 'Previous 7 days' : 'Earlier'
}
