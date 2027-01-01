/**
 * A plan limit's name in few words. The server's labels are written out and differ by agent ("5
 * hours", "5-hour limit", "Current session", "Gemini weekly"): a label is the window it runs over
 * and, for some, a family of models before it. Every place that shows limits says the window the same
 * short way, and a family that has several windows once, over them. A label that names no window
 * ("Included") stays as it is.
 */

/** `family` is '' for a limit of the whole plan. */
export type LimitWords = { family: string; window: string }

const HOURS = /^(\d+)\s*-?\s*h(?:ours?|rs?)?$/i
const DAYS = /^(\d+)\s*-?\s*d(?:ays?)?$/i
const WINDOW = String.raw`session|weekly|week|daily|day|monthly|month|\d+\s*-?\s*(?:hours?|hrs?|h|days?|d)`
const LAST = new RegExp(String.raw`^(?:(.+?)[\s·:,]+)?(${WINDOW})$`, 'i')
const FIRST = new RegExp(String.raw`^(${WINDOW})[\s·:,]+(.+)$`, 'i')

function windowWord(window: string): string {
  const hours = HOURS.exec(window)
  if (hours) return `${hours[1]}h`
  const days = DAYS.exec(window)
  if (days) return days[1] === '7' ? 'Weekly' : days[1] === '1' ? 'Daily' : `${days[1]}d`
  if (/^session/i.test(window)) return 'Session'
  if (/^week/i.test(window)) return 'Weekly'
  return /^month/i.test(window) ? 'Monthly' : 'Daily'
}

export function limitWords(label: string): LimitWords {
  const said = label
    .trim()
    .replace(/\s+limits?$/i, '')
    .replace(/^current\s+(?=session$)/i, '')
  const last = LAST.exec(said)
  if (last) return { family: last[1] ?? '', window: windowWord(last[2]!) }
  const first = FIRST.exec(said)
  if (first) return { family: first[2]!, window: windowWord(first[1]!) }
  return { family: '', window: said || label }
}

const HOUR = 3_600_000
const LENGTHS: Record<string, number> = {
  Session: 5 * HOUR,
  Daily: 24 * HOUR,
  Weekly: 168 * HOUR,
  Monthly: 720 * HOUR,
}

/** How long the window of a limit runs, in ms; undefined where its label names none. */
export function windowLength(label: string): number | undefined {
  const { window } = limitWords(label)
  const counted = /^(\d+)([hd])$/.exec(window)
  if (counted) return Number(counted[1]) * (counted[2] === 'd' ? 24 * HOUR : HOUR) || undefined
  return LENGTHS[window]
}

const small = (word: string) =>
  (/^[A-Z][a-z]/.test(word) ? word[0]!.toLowerCase() : word[0]!) + word.slice(1)

/** "5h", "Weekly", "Opus weekly", "Spark 5h". */
export function shortLimit(label: string): string {
  const { family, window } = limitWords(label)
  return family ? `${family} ${small(window)}` : window
}

/**
 * A limit's name as a sentence has it: "5-hour limit", "weekly limit", "Opus weekly limit". A family
 * keeps its capitals, as the name it is.
 */
export function limitName(label: string | undefined): string {
  if (!label) return 'usage limit'
  const { family, window } = limitWords(label)
  const long = window.replace(/^(\d+)h$/, '$1-hour').replace(/^(\d+)d$/, '$1-day')
  return `${family ? `${family} ` : ''}${small(long)}${/\blimits?\b/i.test(long) ? '' : ' limit'}`
}

/** Limits of one family, each with the word it goes by there. */
export type LimitGroup<Limit> = { family: string; limits: { limit: Limit; word: string }[] }

/**
 * The limits of an account by family, in the order they were reported. Only where every one of them
 * belongs to a family and one family has several is the family said over them; else they are one group
 * without a name, and a limit of a few models says so in its own.
 */
export function limitGroups<Limit extends { label: string }>(
  limits: readonly Limit[],
): LimitGroup<Limit>[] {
  const groups: LimitGroup<Limit>[] = []
  for (const limit of limits) {
    const { family, window } = limitWords(limit.label)
    const own = groups.find((group) => group.family === family)
    if (own) own.limits.push({ limit, word: window })
    else groups.push({ family, limits: [{ limit, word: window }] })
  }
  const byFamily =
    groups.every((group) => group.family !== '') && groups.some((group) => group.limits.length > 1)
  if (byFamily) return groups
  return limits.length > 0
    ? [{ family: '', limits: limits.map((limit) => ({ limit, word: shortLimit(limit.label) })) }]
    : []
}
