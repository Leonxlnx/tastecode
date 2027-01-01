/**
 * The chart frame the visuals share: line charts (one series or several) and column charts, drawn
 * in real pixels (the plot is measured, so text, dots and strokes keep their size at any width),
 * with a value axis of round numbers, quiet grid lines, labels that never collide, and a readout
 * that follows the pointer or the arrow keys. Everything here is built from numbers: an agent's
 * text only ever lands in text nodes. Styles: chat.css (`.yl-vis__chart`).
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { number, words } from './visualKit'

/** The plot's width before it is measured (and in tests, where nothing has a size). */
const GUESS = 560

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width))
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return [ref, width || GUESS] as const
}

/** Round steps for a value axis: about `count` steps of 1, 2, 2.5 or 5 times a power of ten. */
export function ticks(low: number, high: number, count = 4): number[] {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return [0, 1]
  if (low === high) {
    const pad = Math.abs(low) * 0.1 || 1
    low -= pad
    high += pad
  }
  const raw = (high - low) / count
  const size = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * size).find((s) => s >= raw * 0.999) ?? raw
  const from = Math.floor(low / step + 1e-9) * step
  const to = Math.ceil(high / step - 1e-9) * step
  const out: number[] = []
  for (let v = from; v <= to + step / 2 && out.length < 12; v += step)
    out.push(Number(v.toPrecision(12)))
  return out
}

const short = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, notation: 'compact' })

/** An axis label: short, with a unit of up to three letters glued on ("200ms", "1.2k"). */
export const axisLabel = (n: number, unit = '') => {
  const shown = Math.abs(n) >= 1000 ? short.format(n) : number(n)
  return unit && unit.length <= 3 && !/\s/.test(unit) ? `${shown}${unit}` : shown
}

/** About how wide a label is drawn at 11px (no measuring: the numbers are short). */
const textWidth = (text: string) => text.length * 6.4

/** A smooth line through the points that never overshoots them (monotone cubic). */
export function smooth(points: [number, number][]): string {
  if (points.length === 0) return ''
  if (points.length < 3) return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ')
  const n = points.length
  const dx: number[] = []
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1]![0] - points[i]![0])
    slope.push((points[i + 1]![1] - points[i]![1]) / (dx[i] || 1))
  }
  const tangent = [slope[0]!]
  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1]!
    const b = slope[i]!
    tangent.push(
      a * b <= 0
        ? 0
        : (3 * (dx[i - 1]! + dx[i]!)) /
            ((2 * dx[i]! + dx[i - 1]!) / a + (dx[i]! + 2 * dx[i - 1]!) / b),
    )
  }
  tangent.push(slope[n - 2]!)
  let d = `M${points[0]![0]},${points[0]![1]}`
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i]!
    const [x1, y1] = points[i + 1]!
    const h = dx[i]! / 3
    d += ` C${x0 + h},${y0 + tangent[i]! * h} ${x1 - h},${y1 - tangent[i + 1]! * h} ${x1},${y1}`
  }
  return d
}

/** Which of `count` labels to show so that none collide in `room` pixels (first and last always). */
export function spaced(labels: string[], room: number): Set<number> {
  const count = labels.length
  if (count === 0) return new Set()
  const widest = Math.max(...labels.map(textWidth), 24) + 14
  const fit = Math.max(2, Math.floor(room / widest))
  if (count <= fit) return new Set(labels.map((_, i) => i))
  const every = Math.ceil((count - 1) / (fit - 1))
  const shown = new Set<number>()
  for (let i = 0; i < count; i += every) shown.add(i)
  // The last label replaces the one before it when they would touch.
  const last = count - 1
  const before = Math.max(...shown)
  if (before !== last && (last - before) * (room / (count - 1)) < widest) shown.delete(before)
  shown.add(last)
  return shown
}

export type Series = { name: string; values: (number | null)[] }

type Frame = {
  width: number
  height: number
  left: number
  right: number
  top: number
  bottom: number
  low: number
  high: number
  grid: number[]
}

function frame(width: number, height: number, all: number[], unit: string, zero: boolean): Frame {
  let low = Math.min(...all)
  let high = Math.max(...all)
  if (zero || low >= 0) low = Math.min(0, low)
  if (zero) high = Math.max(0, high)
  if (!zero && low >= 0) {
    // A line of values far from zero gets an axis that starts near them, not at zero.
    const tight = Math.min(...all)
    if (tight > (high - tight) * 1.5) low = tight
  }
  const grid = ticks(low, high, height < 140 ? 3 : 4)
  const left = Math.max(...grid.map((n) => textWidth(axisLabel(n, unit)))) + 12
  return {
    width,
    height,
    left,
    right: 10,
    top: 10,
    bottom: 24,
    low: grid[0]!,
    high: grid[grid.length - 1]!,
    grid,
  }
}

const yOf = (f: Frame, v: number) =>
  f.top + (1 - (v - f.low) / (f.high - f.low || 1)) * (f.height - f.top - f.bottom)

function Grid({ f, unit }: { f: Frame; unit: string }) {
  return (
    <g className="yl-vis__grid" aria-hidden>
      {f.grid.map((v, i) => {
        const y = Math.round(yOf(f, v)) + 0.5
        return (
          <g key={i}>
            <line
              x1={f.left}
              x2={f.width - f.right}
              y1={y}
              y2={y}
              data-zero={v === 0 || undefined}
            />
            <text x={f.left - 10} y={y} dy="0.32em" textAnchor="end">
              {axisLabel(v, unit)}
            </text>
          </g>
        )
      })}
    </g>
  )
}

/** `band`: how wide each one's place is, where they stand under something as wide (a column). */
function XLabels({
  f,
  labels,
  at,
  band = 0,
}: {
  f: Frame
  labels: string[]
  at: (i: number) => number
  band?: number
}) {
  const shown = spaced(labels, f.width - f.left - f.right)
  const last = labels.length - 1
  return (
    <g className="yl-vis__xs" aria-hidden>
      {labels.map((label, i) =>
        shown.has(i) ? (
          <text
            key={i}
            x={at(i)}
            y={f.height - 6}
            textAnchor={
              label.length * 7 <= band
                ? 'middle'
                : labels.length > 2 && i === 0
                  ? 'start'
                  : i === last && last > 0
                    ? 'end'
                    : 'middle'
            }
          >
            {label}
          </text>
        ) : null,
      )}
    </g>
  )
}

/** The card that follows the pointer: the column's name and every shown series' value. */
function Readout({
  x,
  width,
  head,
  rows,
}: {
  x: number
  width: number
  head: string
  rows: { name: string; value: string; i: number }[]
}) {
  const flip = x > width * 0.62
  return (
    <div
      className="yl-vis__readout"
      data-right={flip || undefined}
      style={{ left: `${x}px` } as CSSProperties}
    >
      <b>{head}</b>
      {rows.map((row) => (
        <span key={row.i} className="yl-vis__readrow" data-i={row.i}>
          {rows.length > 1 && <i className="yl-vis__stroke-key" />}
          <span>{row.name}</span>
          <em>{row.value}</em>
        </span>
      ))}
    </div>
  )
}

/** Pointer and arrow keys pick a column; Escape and leaving let go. */
function usePick(count: number, at: (i: number) => number) {
  const [pick, setPick] = useState<number | null>(null)
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - box.left
    let best = 0
    for (let i = 1; i < count; i++) if (Math.abs(at(i) - x) < Math.abs(at(best) - x)) best = i
    setPick(best)
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const step = e.key === 'ArrowRight' ? 1 : -1
      setPick((was) => Math.max(0, Math.min(count - 1, (was ?? (step > 0 ? -1 : count)) + step)))
    } else if (e.key === 'Escape' && pick !== null) {
      // Spent here: the chat around the chart stops the agent on an Escape nobody used.
      e.preventDefault()
      setPick(null)
    }
  }
  return { pick, move, leave: () => setPick(null), key, blur: () => setPick(null) }
}

export function LineChart({
  labels,
  series,
  unit = '',
  height = 176,
  hidden = [],
}: {
  labels: string[]
  series: Series[]
  unit?: string
  height?: number
  hidden?: number[]
}) {
  const [box, width] = useWidth()
  const count = Math.max(labels.length, ...series.map((s) => s.values.length), 2)
  const shown = series.map((s, i) => ({ ...s, i })).filter((s) => !hidden.includes(s.i))
  const all = shown.flatMap((s) =>
    s.values.filter((v): v is number => v !== null && Number.isFinite(v)),
  )
  const f = frame(width, height, all.length ? all : [0, 1], unit, false)
  const at = (i: number) => f.left + (i / (count - 1)) * (f.width - f.left - f.right)
  const { pick, move, leave, key, blur } = usePick(count, at)
  const names = Array.from({ length: count }, (_, i) => labels[i] ?? String(i + 1))
  const one = series.length === 1
  const baseline = yOf(f, Math.max(f.low, Math.min(0, f.high)))
  return (
    <div
      ref={box}
      className="yl-vis__chart"
      tabIndex={0}
      role="group"
      aria-roledescription="chart"
      onKeyDown={key}
      onBlur={blur}
    >
      <svg
        width={f.width}
        height={f.height}
        onPointerMove={move}
        onPointerLeave={leave}
        aria-hidden
      >
        <Grid f={f} unit={unit} />
        {shown.map((s) => {
          const points = s.values.flatMap((v, j): [number, number][] =>
            v === null || !Number.isFinite(v) ? [] : [[at(j), yOf(f, v)]],
          )
          if (points.length === 0) return null
          const d = smooth(points)
          return (
            <g key={s.i} className="yl-vis__series" data-i={s.i}>
              {one && points.length > 1 && (
                <path
                  className="yl-vis__area"
                  d={`${d} L${points[points.length - 1]![0]},${baseline} L${points[0]![0]},${baseline} Z`}
                />
              )}
              <path className="yl-vis__stroke" d={d} pathLength={1} />
              {one && pick === null && (
                <circle
                  className="yl-vis__end"
                  cx={points[points.length - 1]![0]}
                  cy={points[points.length - 1]![1]}
                  r={3.5}
                />
              )}
            </g>
          )
        })}
        <XLabels f={f} labels={names} at={at} />
        {pick !== null && (
          <g className="yl-vis__pick">
            <line x1={at(pick)} x2={at(pick)} y1={f.top - 4} y2={f.height - f.bottom} />
            {shown.map((s) => {
              const v = s.values[pick]
              return v === null || v === undefined || !Number.isFinite(v) ? null : (
                <circle key={s.i} data-i={s.i} cx={at(pick)} cy={yOf(f, v)} r={4} />
              )
            })}
          </g>
        )}
      </svg>
      {pick !== null && (
        <Readout
          x={at(pick)}
          width={f.width}
          head={names[pick]!}
          rows={shown.flatMap((s) => {
            const v = s.values[pick]
            return v === null || v === undefined || !Number.isFinite(v)
              ? []
              : [{ name: s.name, value: number(v, unit), i: s.i }]
          })}
        />
      )}
    </div>
  )
}

export function ColumnChart({
  items,
  unit = '',
  height = 196,
}: {
  items: [string, number][]
  unit?: string
  height?: number
}) {
  const [box, width] = useWidth()
  const count = Math.max(items.length, 1)
  const f = frame(width, height, items.map(([, n]) => n).concat(0), unit, true)
  const room = f.width - f.left - f.right
  const band = room / count
  const bar = Math.max(4, Math.min(40, band * 0.62))
  const at = (i: number) => f.left + band * (i + 0.5)
  const { pick, move, leave, key, blur } = usePick(count, at)
  const zero = yOf(f, 0)
  const labelled = count <= 14 && band >= 30
  return (
    <div
      ref={box}
      className="yl-vis__chart"
      tabIndex={0}
      role="group"
      aria-roledescription="chart"
      onKeyDown={key}
      onBlur={blur}
    >
      <svg
        width={f.width}
        height={f.height}
        onPointerMove={move}
        onPointerLeave={leave}
        aria-hidden
      >
        <Grid f={f} unit={unit} />
        <g className="yl-vis__columns" data-pick={pick !== null || undefined}>
          {items.map(([, n], i) => {
            const y = yOf(f, n)
            const top = Math.min(y, zero)
            const tall = Math.max(Math.abs(zero - y), 1.5)
            const r = Math.min(4, bar / 2, tall)
            const x = at(i) - bar / 2
            // Rounded at the end away from zero only.
            const d =
              n >= 0
                ? `M${x},${top + tall} V${top + r} Q${x},${top} ${x + r},${top} H${x + bar - r} Q${x + bar},${top} ${x + bar},${top + r} V${top + tall} Z`
                : `M${x},${top} V${top + tall - r} Q${x},${top + tall} ${x + r},${top + tall} H${x + bar - r} Q${x + bar},${top + tall} ${x + bar},${top + tall - r} V${top} Z`
            return (
              <g
                key={i}
                data-on={pick === i || undefined}
                style={{ '--yl-vis-i': Math.min(i, 24) } as CSSProperties}
              >
                <path className="yl-vis__colbar" d={d} data-neg={n < 0 || undefined} />
                {labelled && (
                  <text
                    className="yl-vis__colvalue"
                    x={at(i)}
                    y={n >= 0 ? top - 6 : top + tall + 13}
                    textAnchor="middle"
                  >
                    {axisLabel(n, unit)}
                  </text>
                )}
              </g>
            )
          })}
        </g>
        <XLabels f={f} labels={items.map(([label]) => label)} at={at} band={band} />
      </svg>
      {pick !== null && !labelled && items[pick] && (
        <Readout
          x={at(pick)}
          width={f.width}
          head={items[pick][0]}
          rows={[{ name: '', value: number(items[pick][1], unit), i: 0 }]}
        />
      )}
    </div>
  )
}

/** A stat's small trend: real pixels, a soft fill under it and the last point marked. */
export function Spark({ values }: { values: number[] }): ReactNode {
  const [box, width] = useWidth()
  if (values.length < 2) return null
  const h = 30
  const low = Math.min(...values)
  const span = Math.max(...values) - low || 1
  const points = values.map((v, i): [number, number] => [
    2 + (i / (values.length - 1)) * (width - 6),
    3 + (1 - (v - low) / span) * (h - 6),
  ])
  const d = smooth(points)
  const [ex, ey] = points[points.length - 1]!
  return (
    <div ref={box} className="yl-vis__spark" aria-hidden>
      <svg width={width} height={h}>
        <path className="yl-vis__spark-area" d={`${d} L${ex},${h} L${points[0]![0]},${h} Z`} />
        <path className="yl-vis__spark-line" d={d} pathLength={1} />
        <circle className="yl-vis__spark-end" cx={ex} cy={ey} r={2.5} />
      </svg>
    </div>
  )
}

/** A change with its direction drawn, coloured only when the visual says which way is better. */
export function Change({
  way,
  better,
  children,
}: {
  way: 'up' | 'down' | ''
  better?: unknown
  children: ReactNode
}) {
  const wants = words(better).toLowerCase()
  const good = (wants === 'higher' && way === 'up') || (wants === 'lower' && way === 'down')
  const bad = (wants === 'higher' && way === 'down') || (wants === 'lower' && way === 'up')
  return (
    <span
      className="yl-vis__change"
      data-way={way || undefined}
      data-good={good || undefined}
      data-bad={bad || undefined}
    >
      {way && (
        <svg viewBox="0 0 10 10" aria-hidden>
          <path d={way === 'up' ? 'M5 8.5V1.8M2 4.6 5 1.6l3 3' : 'M5 1.5v6.7M2 5.4l3 3 3-3'} />
        </svg>
      )}
      {way && <span className="yl-sr">{way === 'up' ? 'up ' : 'down '}</span>}
      {children}
    </span>
  )
}

export const seriesName = (value: unknown, i: number) => words(value) || `Series ${i + 1}`
