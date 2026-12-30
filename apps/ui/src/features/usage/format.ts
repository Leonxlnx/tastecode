/**
 * The words and numbers of Settings › Usage: periods, token counts, values at API prices,
 * days and weeks on the time axis, and how long ago the index was built. The classic client's
 * formats (apps/web `ui/usage/usage-format.ts`, `usage-sheets.ts`), in English as it wrote
 * them, so the two read the same.
 */
import type { UsagePeriod, UsageSlot } from '@yolren/contracts'
import { plainYear } from '../../locale'

export const PERIODS: { id: UsagePeriod; label: string; within: string }[] = [
  { id: '7d', label: 'Last 7 days', within: 'in the last 7 days' },
  { id: '30d', label: 'Last 30 days', within: 'in the last 30 days' },
  { id: '90d', label: 'Last 90 days', within: 'in the last 90 days' },
  { id: '365d', label: 'Last year', within: 'in the last year' },
  { id: 'all', label: 'All time', within: 'yet' },
]

export const periodOf = (id: UsagePeriod) => PERIODS.find((one) => one.id === id) ?? PERIODS[1]!

const integer = new Intl.NumberFormat('en-US')
const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export const formatInteger = (value: number) => integer.format(Math.round(value))

/** "950", "12.3K", "1.23M", "51.4B": three significant figures at most. */
export function formatTokens(value: number): string {
  const absolute = Math.abs(value)
  if (absolute < 1_000) return formatInteger(value)
  const units = [
    { size: 1e12, suffix: 'T' },
    { size: 1e9, suffix: 'B' },
    { size: 1e6, suffix: 'M' },
    { size: 1e3, suffix: 'K' },
  ]
  const unit = units.find((one) => absolute >= one.size)!
  const scaled = value / unit.size
  const digits = Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2
  return `${scaled.toFixed(digits).replace(/\.0+$|(?<=\.[0-9])0+$/, '')}${unit.suffix}`
}

/** "$1,234.56", and "under $0.01" for a value that would round to nothing. */
export const formatValue = (value: number) =>
  value > 0 && value < 0.005 ? 'under $0.01' : money.format(value)

/** The round number an axis ends on, its half as round: 1, 2, 4, 5, 6 or 8 of a power of ten. */
export function niceTop(value: number): number {
  if (value <= 0) return 0
  const power = 10 ** Math.floor(Math.log10(value))
  const step = [1, 2, 3, 4, 5, 6, 8, 10].find((one) => one * power >= value * 0.999) ?? 10
  return step * power
}

/** "1 session", "84 sessions". */
export const plural = (value: number, one: string, many: string) =>
  `${formatInteger(value)} ${value === 1 ? one : many}`

/** A day key ("2026-10-17") at local noon, so no time zone moves it to another day. */
export function dateFromKey(key: string): Date {
  const [year = 1970, month = 1, day = 1] = key.split('-').map(Number)
  return new Date(year, month - 1, day, 12)
}

/** The local calendar day of a moment, as the history keys its days. */
export function dayKey(at: number): string {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const monthName = new Intl.DateTimeFormat('en-US', { month: 'short' })

/** "Oct 3", "Sat, Oct 3", with the year when it isn't the reference year. */
export function dayText(key: string, referenceYear: number, withWeekday = false): string {
  const date = dateFromKey(key)
  return plainYear(
    new Intl.DateTimeFormat('en-US', {
      ...(withWeekday ? { weekday: 'short' } : {}),
      month: 'short',
      day: 'numeric',
      ...(date.getFullYear() === referenceYear ? {} : { year: 'numeric' }),
    }).format(date),
  )
}

/** "Oct 6 – 12", "Sep 29 – Oct 5", with the year when it isn't the reference year. */
export function rangeText(start: string, end: string, referenceYear: number): string {
  if (start === end) return dayText(start, referenceYear, true)
  const from = dateFromKey(start)
  const to = dateFromKey(end)
  if (from.getFullYear() === to.getFullYear() && from.getMonth() === to.getMonth()) {
    const year = to.getFullYear() === referenceYear ? '' : ` ${to.getFullYear()}`
    return `${monthDay.format(from)} – ${to.getDate()}${year}`
  }
  const head = dayText(
    start,
    from.getFullYear() === to.getFullYear() ? from.getFullYear() : referenceYear,
  )
  return `${head} – ${dayText(end, referenceYear)}`
}

/** "Mar", and the year in January's place so a long axis keeps its years. */
const monthText = (date: Date) =>
  date.getMonth() === 0 ? String(date.getFullYear()) : monthName.format(date)

/** A labelled point on the time axis, between its first and last slot. */
export type AxisTick = { index: number; label: string }

/** The labels between the axis's ends: every weekday on a week, Mondays on a month, and the
    starts of months on anything longer. */
export function axisTicks(slots: readonly UsageSlot[], span: 1 | 7): AxisTick[] {
  const ticks: AxisTick[] = []
  for (let index = 1; index < slots.length - 1; index += 1) {
    const slot = slots[index]!
    const start = dateFromKey(slot.start)
    if (span === 7) {
      // The week that holds the first of a month carries that month.
      const end = dateFromKey(slot.end)
      const first =
        start.getDate() === 1 ? start : end.getDate() < start.getDate() ? end : undefined
      if (first) ticks.push({ index, label: monthText(first) })
    } else if (slots.length <= 14) {
      ticks.push({ index, label: weekday.format(start) })
    } else if (slots.length <= 45) {
      if (start.getDay() === 1) ticks.push({ index, label: monthDay.format(start) })
    } else if (start.getDate() === 1) {
      ticks.push({ index, label: monthText(start) })
    }
  }
  return ticks
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'} ago`
}

/** "Codex", "Codex and Grok", "Claude Code, Codex and Grok". */
export function listText(items: readonly string[]): string {
  if (items.length < 2) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/** An amount of the figure that is shown: "$12.40" or "1.23M". */
export const sayFigure = (figure: 'value' | 'tokens', amount: number) =>
  figure === 'value' ? formatValue(amount) : formatTokens(amount)
