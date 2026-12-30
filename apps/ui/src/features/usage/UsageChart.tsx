/**
 * What was used over the period (Settings › Usage): a bar a day, or a week on a long period, in the
 * app's colour, on round lines. The pointer or the arrow keys read one bar: the others step back, and
 * the figure over the chart says that day in place of the whole (`onRead`; settings/Usage.tsx). A
 * card at the pointer lay over the bars beside it. Another period or another figure lets the bars
 * glide to their new height.
 * Styles: styles/features/usage.css.
 */
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { formatTokens, niceTop, type AxisTick } from './format'

/** Room kept between two axis labels, and the width of one character, in percent of the plot. */
const LABEL_GAP = 2.4
const LABEL_CHAR = 1.08

export type Figure = 'value' | 'tokens'

/** The time under the bars: each slot's name and the dates to print. */
export type ChartAxis = {
  /** "Sat, Oct 3" or "Sep 29 – Oct 5", one per slot. */
  slots: readonly string[]
  ticks: readonly AxisTick[]
  start: string
  end: string
}

export type ChartPart = {
  id: string
  name: string
  mark: ReactNode
  tokens: number
  value: number
  slots: readonly { tokens: number; value: number }[]
  /** Some of it is by models without a known price. */
  unpriced: boolean
}

/** An axis line's own number: "$150", "1.5B". */
const sayLine = (figure: Figure, amount: number) =>
  figure === 'value'
    ? `$${amount >= 1000 ? formatTokens(amount) : Number(amount.toFixed(2))}`
    : formatTokens(amount)

/** The dates that fit between the two ends, each kept clear of its neighbours. */
function placeTicks(axis: ChartAxis, slots: number) {
  const half = (label: string) => (label.length * LABEL_CHAR) / 2
  let right = axis.start.length * LABEL_CHAR + LABEL_GAP
  const limit = 100 - axis.end.length * LABEL_CHAR - LABEL_GAP
  const placed: (AxisTick & { x: number })[] = []
  for (const tick of axis.ticks) {
    const x = ((tick.index + 0.5) / slots) * 100
    if (x - half(tick.label) < right || x + half(tick.label) > limit) continue
    placed.push({ ...tick, x })
    right = x + half(tick.label) + LABEL_GAP
  }
  return placed
}

export function UsageChart({
  parts,
  figure,
  axis,
  unit,
  read,
  onRead,
}: {
  parts: readonly ChartPart[]
  figure: Figure
  axis: ChartAxis
  /** "day", or "week" on a long period. */
  unit: string
  /** The bar that is read now, if any. */
  read: number | undefined
  onRead: (slot: number | undefined) => void
}) {
  const count = axis.slots.length
  const at = read !== undefined && read < count ? read : undefined
  const totals = axis.slots.map((_, slot) =>
    parts.reduce((sum, part) => sum + (part.slots[slot]?.[figure] ?? 0), 0),
  )
  // A day whose models have no price was used all the same: the lowest bar, not an empty place.
  const used = axis.slots.map((_, slot) =>
    parts.some((part) => (part.slots[slot]?.tokens ?? 0) > 0),
  )
  const top = niceTop(Math.max(0, ...totals), figure === 'value' ? 0.01 : 1)
  const heightOf = (amount: number) => (top > 0 ? (amount / top) * 100 : 0)

  const slotAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    return Math.max(
      0,
      Math.min(count - 1, Math.floor(((e.clientX - box.left) / box.width) * count)),
    )
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const step = (e.shiftKey ? 7 : 1) * (e.key === 'ArrowLeft' ? -1 : 1)
      onRead(Math.max(0, Math.min(count - 1, (at ?? count - 1) + step)))
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      onRead(e.key === 'Home' ? 0 : count - 1)
    } else if (e.key === 'Escape' && at !== undefined) {
      e.preventDefault()
      e.stopPropagation()
      onRead(undefined)
    }
  }

  return (
    <div className="f-usage-chart">
      <div className="f-usage-chart__lines" aria-hidden>
        {[1, 0.5, 0].map((share) => (
          <span key={share} style={{ bottom: `${share * 100}%` }}>
            <i key={`${figure}${top}`}>{share === 0 ? '0' : sayLine(figure, top * share)}</i>
          </span>
        ))}
      </div>
      <div
        className="f-usage-chart__plot"
        tabIndex={0}
        role="img"
        data-reading={at === undefined ? undefined : ''}
        aria-label={`${figure === 'value' ? 'Cost' : 'Tokens'} a ${unit}. The arrow keys read one ${unit}.`}
        onPointerMove={(e) => {
          const next = slotAt(e)
          if (next !== at) onRead(next)
        }}
        onPointerLeave={() => onRead(undefined)}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) onRead(at ?? count - 1)
        }}
        onBlur={() => onRead(undefined)}
      >
        {totals.map((amount, slot) => (
          <span key={slot} className="f-usage-chart__slot" data-read={slot === at || undefined}>
            <span
              className="f-usage-chart__bar"
              data-none={(amount <= 0 && !used[slot]) || undefined}
              style={{
                height: `${heightOf(amount)}%`,
                animationDelay: `${(slot / count) * 140}ms`,
              }}
            />
          </span>
        ))}
      </div>
      <div className="f-usage-chart__axis" aria-hidden>
        <span>{axis.start}</span>
        {placeTicks(axis, count).map((tick) => (
          <span key={tick.index} className="f-usage-chart__tick" style={{ left: `${tick.x}%` }}>
            {tick.label}
          </span>
        ))}
        <span>{axis.end}</span>
      </div>
    </div>
  )
}
