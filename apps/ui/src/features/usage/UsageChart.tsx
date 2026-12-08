/**
 * One agent's tokens over the period (Settings › Usage): a bar a day, or a week on a long
 * period, in ink, on the agent's own scale. The busiest bar carries its count; the dates sit
 * under the baseline. The pointer or the arrow keys read one bar: the hover card's grey
 * grows in under it and a hint-like card above says its date, tokens and value.
 *
 * Drawn as an SVG at the plot's measured width (whole pixels, so bars don't blur), as the
 * classic client's chart was (apps/web `ui/usage/UsageChart.tsx`), in this window's ink and
 * greys: no hue, no gradient. Styles: styles/features/usage.css.
 */
import { useLayoutEffect, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { UsageFigures } from '@yolren/contracts'
import { formatTokens, formatValue, type AxisTick } from './format'

/** The plot's height, with room above the tallest bar for its count. */
const HEIGHT = 76
const LABEL_ROOM = 18
const BASE = HEIGHT - 0.5
const AMPLITUDE = BASE - LABEL_ROOM
/** A slot with any use stays visible however small it is. */
const MIN_BAR = 2
const MAX_BAR = 18
/** His bars' corners (DESIGN-LANGUAGE 1.5: bars 2px). */
const RADIUS = 2
/** Room kept between two axis labels, and the width of one character, in pixels. */
const LABEL_GAP = 14
const LABEL_CHAR = 6.2
/** Room the reading needs on a bar's right before it goes to the left. */
const TIP_ROOM = 260

/** One axis for every chart on the page: each slot's name and the dates to print. */
export type ChartAxis = {
  /** "Sat, Oct 3" or "Sep 29 – Oct 5", one per slot. */
  slots: readonly string[]
  ticks: readonly AxisTick[]
  start: string
  end: string
}

/** A bar from the baseline up to `top`, rounded at its top only. */
function barPath(x: number, width: number, top: number): string {
  const r = Math.min(RADIUS, width / 2, BASE - top)
  return (
    `M${x},${BASE}V${top + r}Q${x},${top} ${x + r},${top}` +
    `H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${BASE}Z`
  )
}

type Bars = {
  slot: number
  items: { path: string; x: number }[]
  peak?: { x: number; y: number; tokens: number }
}

function drawBars(slots: readonly UsageFigures[], width: number): Bars | undefined {
  if (width <= 0 || slots.length === 0) return undefined
  const slot = width / slots.length
  const bar = Math.max(1, Math.min(MAX_BAR, Math.round(slot - Math.max(2, slot * 0.3))))
  const max = Math.max(0, ...slots.map((entry) => entry.tokens))
  let peak: Bars['peak']
  const items = slots.map((entry, index) => {
    const x = index * slot
    if (entry.tokens <= 0 || max <= 0) return { path: '', x }
    const top = BASE - Math.max(MIN_BAR, (entry.tokens / max) * AMPLITUDE)
    const left = Math.round(x + slot / 2 - bar / 2)
    if (!peak || entry.tokens > peak.tokens)
      peak = { x: left + bar / 2, y: top, tokens: entry.tokens }
    return { path: barPath(left, bar, top), x }
  })
  return { slot, items, ...(peak ? { peak } : {}) }
}

/** The axis labels that fit between its two ends, each kept clear of its neighbours. */
function placeTicks(axis: ChartAxis, slots: number, width: number) {
  if (width <= 0 || slots <= 0) return []
  const half = (label: string) => (label.length * LABEL_CHAR) / 2
  let right = axis.start.length * LABEL_CHAR + LABEL_GAP
  const limit = width - axis.end.length * LABEL_CHAR - LABEL_GAP
  const placed: (AxisTick & { x: number })[] = []
  for (const tick of axis.ticks) {
    const x = ((tick.index + 0.5) / slots) * width
    if (x - half(tick.label) < right || x + half(tick.label) > limit) continue
    placed.push({ ...tick, x })
    right = x + half(tick.label) + LABEL_GAP
  }
  return placed
}

/** The element's width, kept current as the column resizes. */
function useWidth(element: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!element) return
    const measure = () => setWidth(Math.floor(element.getBoundingClientRect().width))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return width
}

export function UsageChart({
  name,
  slots,
  axis,
  unit,
}: {
  /** The agent's name, for the chart's label. */
  name: string
  slots: UsageFigures[]
  axis: ChartAxis
  /** "day", or "week" on a long period. */
  unit: string
}) {
  const count = slots.length
  const [plot, setPlot] = useState<HTMLDivElement | null>(null)
  const width = useWidth(plot)
  const [reading, setReading] = useState<number>()
  const active = reading !== undefined && reading < count ? reading : undefined
  const bars = drawBars(slots, width)
  const ticks = placeTicks(axis, count, width)

  const indexAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const index = Math.floor(((e.clientX - box.left) / box.width) * count)
    return Math.max(0, Math.min(count - 1, index))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const step = (e.shiftKey ? 7 : 1) * (e.key === 'ArrowLeft' ? -1 : 1)
      setReading(Math.max(0, Math.min(count - 1, (active ?? count - 1) + step)))
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      setReading(e.key === 'Home' ? 0 : count - 1)
    } else if (e.key === 'Escape' && active !== undefined) {
      e.preventDefault()
      e.stopPropagation()
      setReading(undefined)
    }
  }

  const entry = active === undefined ? undefined : slots[active]
  const slotWidth = bars?.slot ?? 0
  // Tokens with no value come from models without a public price, not free use.
  const value =
    !entry || entry.tokens <= 0
      ? undefined
      : entry.value > 0
        ? formatValue(entry.value)
        : 'not priced'

  return (
    <div className="f-usage-chart">
      <div
        ref={setPlot}
        className="f-usage-chart__plot"
        tabIndex={0}
        role="img"
        aria-label={`${name}, tokens a ${unit}. The arrow keys read one ${unit}.`}
        onPointerMove={(e) => {
          const index = indexAt(e)
          if (index !== active) setReading(index)
        }}
        onPointerLeave={() => setReading(undefined)}
        onKeyDown={onKeyDown}
        onFocus={() => setReading((was) => was ?? count - 1)}
        onBlur={() => setReading(undefined)}
      >
        {bars && (
          <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden>
            {active !== undefined && (
              <rect
                key={active}
                className="f-usage-chart__slot"
                x={Math.round(active * slotWidth) + 0.5}
                y={0.5}
                width={Math.max(1, Math.round(slotWidth) - 1)}
                height={HEIGHT - 1}
                rx={Math.min(6, slotWidth / 2)}
              />
            )}
            <line className="f-usage-chart__base" x1={0} x2={width} y1={BASE} y2={BASE} />
            {bars.items.map((item, index) =>
              item.path ? <path key={index} className="f-usage-chart__bar" d={item.path} /> : null,
            )}
            {bars.peak && (
              <text
                className="f-usage-chart__peak"
                x={Math.min(width - 1, Math.max(1, bars.peak.x))}
                y={bars.peak.y - 6}
                textAnchor={
                  bars.peak.x < 24 ? 'start' : bars.peak.x > width - 24 ? 'end' : 'middle'
                }
              >
                {formatTokens(bars.peak.tokens)}
              </text>
            )}
          </svg>
        )}
        {entry && active !== undefined && (
          <span
            className="f-usage-chart__tip"
            style={{ left: Math.round(active * slotWidth + slotWidth / 2) }}
            // Beside the read bar, on its right; on its left where the right runs out.
            data-side={active * slotWidth > width - TIP_ROOM ? 'end' : undefined}
          >
            {axis.slots[active]}
            <span className="f-usage-chart__figures">
              {entry.tokens > 0 ? `${formatTokens(entry.tokens)} tokens` : 'No use'}
              {value && ` · ${value}`}
            </span>
          </span>
        )}
      </div>
      <div className="f-usage-chart__axis" aria-hidden>
        <span>{axis.start}</span>
        {ticks.map((tick) => (
          <span key={tick.index} className="f-usage-chart__tick" style={{ left: tick.x }}>
            {tick.label}
          </span>
        ))}
        <span>{axis.end}</span>
      </div>
    </div>
  )
}
