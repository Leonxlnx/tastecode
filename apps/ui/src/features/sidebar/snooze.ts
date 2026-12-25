/**
 * The times a chat can be snoozed until (ChatList.tsx), and how the list and its notice say when
 * one comes back. All by the computer's own clock: a morning is 9:00 on that day, also when the
 * clocks change in between.
 */

export type SnoozeTime = {
  id: 'later' | 'morning' | 'tomorrow' | 'week'
  label: string
  /** When that is, at the row's end: "6:30 PM", "Mon 9:00 AM". */
  end: string
  at: number
}

const HOUR = 3_600_000
/** The hour a snoozed chat comes back in the morning. */
const MORNING = 9
/** Before this hour it is still the night: "Later today" would be in the middle of it. */
const NIGHT_ENDS = 5
/** The last hour of the day a chat comes back "later today". */
const EVENING_ENDS = 21

/** 9:00, `days` calendar days after `now`. */
function morning(now: Date, days: number): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, MORNING).getTime()
}

/** Three hours on, at the next full or half hour. */
function later(now: Date): Date {
  const at = new Date(now.getTime() + 3 * HOUR)
  at.setMinutes(Math.ceil((at.getMinutes() + at.getSeconds() / 60) / 30) * 30, 0, 0)
  return at
}

/** The times on offer at `now`, soonest first: those that make sense at that hour, each moment
    once (on a Sunday, next week begins tomorrow). */
export function snoozeTimes(now: number): SnoozeTime[] {
  const date = new Date(now)
  const times: Omit<SnoozeTime, 'end'>[] = []
  if (date.getHours() < NIGHT_ENDS) {
    times.push({ id: 'morning', label: 'This morning', at: morning(date, 0) })
  } else {
    const at = later(date)
    const hours = at.getHours() + at.getMinutes() / 60
    if (at.getDate() === date.getDate() && hours <= EVENING_ENDS)
      times.push({ id: 'later', label: 'Later today', at: at.getTime() })
  }
  times.push({ id: 'tomorrow', label: 'Tomorrow', at: morning(date, 1) })
  const toMonday = (8 - date.getDay()) % 7 || 7
  if (toMonday > 1) times.push({ id: 'week', label: 'Next week', at: morning(date, toMonday) })
  return times.map((one) => ({
    ...one,
    end:
      one.id === 'week'
        ? `${weekday.format(one.at)} ${clock.format(one.at)}`
        : clock.format(one.at),
  }))
}

// The interface's words are English; the clock is written as the system writes it.
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
const weekdayLong = new Intl.DateTimeFormat('en-US', { weekday: 'long' })
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

/** Calendar days from `now` to `at`, whatever the clocks did in between. */
function daysTo(at: number, now: number): number {
  const day = (time: number) => {
    const date = new Date(time)
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  }
  return (day(at) - day(now)) / (24 * HOUR)
}

/** When a chat comes back, in a row's few letters: "6:30 PM", "Tomorrow", "Mon", "Jan 4". */
export function backShort(at: number, now: number): string {
  if (at <= now) return 'Now'
  const days = daysTo(at, now)
  if (days === 0) return clock.format(at)
  if (days === 1) return 'Tomorrow'
  return days < 7 ? weekday.format(at) : monthDay.format(at)
}

/** The same after "Snoozed until": "6:30 PM", "tomorrow at 9:00 AM", "Monday at 9:00 AM". */
export function backLong(at: number, now: number): string {
  const days = daysTo(at, now)
  if (days <= 0) return clock.format(at)
  const day = days === 1 ? 'tomorrow' : days < 7 ? weekdayLong.format(at) : monthDay.format(at)
  return `${day} at ${clock.format(at)}`
}
