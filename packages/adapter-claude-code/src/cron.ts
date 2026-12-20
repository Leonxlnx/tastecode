/**
 * Claude Code's scheduled tasks (`CronCreate`) take "a standard 5-field cron expression in local
 * time: M H DoM Mon DoW" (sdk-tools.d.ts, CronCreateInput.cron). This reads its plain forms:
 * numbers, `*`, `*\/n`, `a-b`, `a-b/n`, `a/n` and lists of those. Anything else (month or day
 * names, `L`, `#`, `@hourly`) is not read, and the caller keeps only what the CLI reported.
 */

const FIELDS = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // day of the month
  { min: 1, max: 12 }, // month
  { min: 0, max: 7 }, // day of the week; 0 and 7 are Sunday
] as const
const FIELD_PART = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/
const MINUTE_MS = 60_000

export type CronMatch = (date: Date) => boolean

function parseField(text: string, min: number, max: number): Set<number> | undefined {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    const match = FIELD_PART.exec(part)
    if (!match) return undefined
    const [, star, first, last, every] = match
    const step = every === undefined ? 1 : Number(every)
    const low = star ? min : Number(first)
    const high = star ? max : last !== undefined ? Number(last) : every !== undefined ? max : low
    if (step < 1 || low < min || high > max || low > high) return undefined
    for (let value = low; value <= high; value += step) values.add(value)
  }
  return values
}

/** Whether a local time matches the expression, or `undefined` when it cannot be read. */
export function parseCron(expression: string): CronMatch | undefined {
  const texts = expression.trim().split(/\s+/)
  if (texts.length !== FIELDS.length) return undefined
  const sets = texts.map((text, index) => parseField(text, FIELDS[index]!.min, FIELDS[index]!.max))
  const [minutes, hours, days, months, weekdays] = sets
  if (!minutes || !hours || !days || !months || !weekdays) return undefined
  if (weekdays.has(7)) weekdays.add(0)
  // As in Vixie cron: when both day fields are restricted, either one matching is enough.
  const eitherDay = !texts[2]!.startsWith('*') && !texts[4]!.startsWith('*')
  return (date) => {
    if (!minutes.has(date.getMinutes()) || !hours.has(date.getHours())) return false
    if (!months.has(date.getMonth() + 1)) return false
    const day = days.has(date.getDate())
    const weekday = weekdays.has(date.getDay())
    return eitherDay ? day || weekday : day && weekday
  }
}

/**
 * The first match later than `after` and earlier than `until`, `offset` ms past its minute
 * (the CLI's per-job offset), or `undefined` when there is none in between.
 */
export function nextCronFire(
  matches: CronMatch,
  after: number,
  until: number,
  offset = 0,
): number | undefined {
  let minute = Math.floor((after - offset) / MINUTE_MS) * MINUTE_MS + MINUTE_MS
  for (; minute + offset < until; minute += MINUTE_MS) {
    if (matches(new Date(minute))) return minute + offset
  }
  return undefined
}
