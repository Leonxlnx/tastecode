import type { CSSProperties, ReactNode } from 'react'
import { FailedIcon, FileIcon, RunningIcon, SkippedIcon, TaskDoneIcon } from '../icons'
import { CheckIcon, FolderIcon } from '../pages/NavIcons'
import { lag, number, pairs, SHADES, words } from './visualKit'
import { MORE } from './VisualKinds'

type Cell = string | number | boolean | null

type Spec =
  | { type: 'bars'; title?: string; note?: string; unit?: string; items: [string, number][] }
  | { type: 'stats'; title?: string; note?: string; items: [string, Cell, string?][] }
  | { type: 'steps'; title?: string; note?: string; items: (string | [string, string])[] }
  | { type: 'compare'; title?: string; note?: string; cols: string[]; rows: Cell[][] }
  | { type: 'tree'; title?: string; note?: string; items: (string | [string, string])[] }
  | { type: 'ring'; title?: string; note?: string; items: [string, number][] }
  | { type: 'line'; title?: string; note?: string; unit?: string; items: [string, number][] }
  | { type: 'timeline'; title?: string; note?: string; items: [string, string, string?][] }
  | { type: 'checks'; title?: string; note?: string; items: [string, string, string?][] }
  | { type: 'share'; title?: string; note?: string; unit?: string; items: [string, number][] }
  | { type: 'heat'; title?: string; note?: string; cols?: number; items: number[] }
  | { type: keyof typeof MORE; title?: string; note?: string; [key: string]: unknown }

const KINDS = new Set([
  'bars',
  'stats',
  'steps',
  'compare',
  'tree',
  'ring',
  'line',
  'timeline',
  'checks',
  'share',
  'heat',
])

export function parseVisual(source: string): Spec | null {
  try {
    const spec = JSON.parse(source) as Spec
    if (spec && typeof spec === 'object' && spec.type in MORE) return spec
    if (!spec || !KINDS.has(spec.type)) return null
    if (spec.type === 'compare')
      return Array.isArray(spec.cols) && Array.isArray(spec.rows) ? spec : null
    return Array.isArray(spec.items) && spec.items.length ? spec : null
  } catch {
    return null
  }
}

function Bars({ spec }: { spec: Extract<Spec, { type: 'bars' }> }) {
  const items = spec.items.filter((item) => Array.isArray(item) && Number.isFinite(item[1]))
  const top = Math.max(...items.map(([, n]) => Math.abs(n)), 0) || 1
  return (
    <div className="yl-vis__bars">
      {items.slice(0, 16).map(([label, n], i) => (
        <div key={i} className="yl-vis__bar" style={lag(i, 45)}>
          <span className="yl-vis__label">{words(label)}</span>
          <span className="yl-vis__track">
            <span className="yl-vis__fill" style={{ width: `${(Math.abs(n) / top) * 100}%` }} />
          </span>
          <span className="yl-vis__value">{number(n, spec.unit)}</span>
        </div>
      ))}
    </div>
  )
}

function Stats({ spec }: { spec: Extract<Spec, { type: 'stats' }> }) {
  return (
    <div className="yl-vis__stats">
      {spec.items.slice(0, 8).map(([label, value, note], i) => {
        const way = note
          ? /^\s*[+↑]/.test(note)
            ? 'up'
            : /^\s*[-−↓]/.test(note)
              ? 'down'
              : ''
          : ''
        return (
          <div key={i} className="yl-vis__stat" style={lag(i, 50)}>
            <span className="yl-vis__big">
              {typeof value === 'number' ? number(value) : words(value)}
            </span>
            <span className="yl-vis__label">{words(label)}</span>
            {note && (
              <span className="yl-vis__delta" data-way={way || undefined}>
                {note}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Steps({ spec }: { spec: Extract<Spec, { type: 'steps' }> }) {
  return (
    <ol className="yl-vis__steps">
      {spec.items.slice(0, 12).map((item, i) => {
        const [head, detail] = Array.isArray(item) ? item : [item, '']
        return (
          <li key={i} className="yl-vis__step" style={lag(i, 60)}>
            <span className="yl-vis__num">{i + 1}</span>
            <span className="yl-vis__says">
              <span className="yl-vis__head">{words(head)}</span>
              {detail && <span className="yl-vis__detail">{words(detail)}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function Mark({ value }: { value: Cell }): ReactNode {
  if (value === true || value === 'yes' || value === '✓')
    return (
      <span className="yl-vis__yes" aria-label="Yes">
        <CheckIcon size={12} />
      </span>
    )
  if (value === false || value === 'no' || value === '✗')
    return <span className="yl-vis__no" aria-label="No" />
  if (typeof value === 'number') return number(value)
  return words(value)
}

function Compare({ spec }: { spec: Extract<Spec, { type: 'compare' }> }) {
  const cols = spec.cols.slice(0, 5)
  return (
    <div className="yl-vis__table">
      <table>
        <thead>
          <tr>
            <th />
            {cols.map((col, i) => (
              <th key={i}>{words(col)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.rows.slice(0, 14).map((row, i) => (
            <tr key={i} style={lag(i, 35)}>
              <th scope="row">{words(row[0])}</th>
              {cols.map((_, c) => (
                <td key={c}>
                  <Mark value={row[c + 1] ?? null} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Tree({ spec }: { spec: Extract<Spec, { type: 'tree' }> }) {
  return (
    <div className="yl-vis__tree">
      {spec.items.slice(0, 40).map((item, i) => {
        const [line, note] = Array.isArray(item) ? item : [item, '']
        const text = words(line)
        const depth = Math.min(Math.floor((text.length - text.trimStart().length) / 2), 8)
        const name = text.trim()
        const folder = name.endsWith('/')
        return (
          <div
            key={i}
            className="yl-vis__node"
            style={{ ...lag(i, 18), '--yl-vis-depth': depth } as CSSProperties}
          >
            <span className="yl-vis__glyph">
              {folder ? <FolderIcon size={14} /> : <FileIcon size={14} />}
            </span>
            <span className="yl-vis__name">{folder ? name.slice(0, -1) : name}</span>
            {note && <span className="yl-vis__note">{words(note)}</span>}
          </div>
        )
      })}
    </div>
  )
}

function Ring({ spec }: { spec: Extract<Spec, { type: 'ring' }> }) {
  return (
    <div className="yl-vis__rings">
      {pairs(spec.items)
        .slice(0, 6)
        .map(([label, n], i) => {
          const share = Math.max(0, Math.min(100, n))
          return (
            <div key={i} className="yl-vis__ring" style={lag(i, 70)}>
              <span className="yl-vis__dial">
                <svg viewBox="0 0 64 64" aria-hidden>
                  <circle className="yl-vis__ring-track" cx="32" cy="32" r="26" pathLength={100} />
                  <circle
                    className="yl-vis__ring-arc"
                    cx="32"
                    cy="32"
                    r="26"
                    pathLength={100}
                    style={{ strokeDasharray: `${share} 100` }}
                  />
                </svg>
                <span className="yl-vis__ring-n">{Math.round(share)}%</span>
              </span>
              <span className="yl-vis__label">{words(label)}</span>
            </div>
          )
        })}
    </div>
  )
}

function Line({ spec }: { spec: Extract<Spec, { type: 'line' }> }) {
  const items = pairs(spec.items).slice(0, 60)
  if (items.length < 2) return null
  const values = items.map(([, n]) => n)
  const low = Math.min(...values)
  const high = Math.max(...values)
  const span = high - low || 1
  const at = values.map((n, i) => [(i / (values.length - 1)) * 100, 36 - ((n - low) / span) * 32])
  const line = at.map(([x, y]) => `${x},${y}`).join(' ')
  const [endX, endY] = at[at.length - 1]!
  const first = values[0]!
  const last = values[values.length - 1]!
  const change = first ? ((last - first) / Math.abs(first)) * 100 : 0
  return (
    <div className="yl-vis__line">
      <div className="yl-vis__line-head">
        <span className="yl-vis__big">{number(last, spec.unit)}</span>
        {first !== last && (
          <span className="yl-vis__delta" data-way={change > 0 ? 'up' : 'down'}>
            {change > 0 ? '↑' : '↓'} {Math.abs(Math.round(change))}%
          </span>
        )}
      </div>
      <div className="yl-vis__plot">
        <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
          <polygon className="yl-vis__area" points={`0,40 ${line} 100,40`} />
          <polyline className="yl-vis__stroke" points={line} />
        </svg>
        <span className="yl-vis__dot" style={{ left: `${endX}%`, top: `${(endY! / 40) * 100}%` }} />
      </div>
      <div className="yl-vis__axis">
        <span>{words(items[0]![0])}</span>
        <span>{words(items[items.length - 1]![0])}</span>
      </div>
    </div>
  )
}

function Timeline({ spec }: { spec: Extract<Spec, { type: 'timeline' }> }) {
  return (
    <ol className="yl-vis__times">
      {spec.items.slice(0, 14).map((item, i) => {
        const [time, what, detail] = Array.isArray(item) ? item : ['', item, '']
        return (
          <li key={i} className="yl-vis__time" style={lag(i, 55)}>
            <span className="yl-vis__when">{words(time)}</span>
            <span className="yl-vis__pin" />
            <span className="yl-vis__says">
              <span className="yl-vis__head">{words(what)}</span>
              {detail && <span className="yl-vis__detail">{words(detail)}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

const STATES: Record<string, string> = {
  pass: 'pass',
  passed: 'pass',
  ok: 'pass',
  done: 'pass',
  fail: 'fail',
  failed: 'fail',
  error: 'fail',
  skip: 'skip',
  skipped: 'skip',
  pending: 'skip',
  run: 'run',
  running: 'run',
}

function Checks({ spec }: { spec: Extract<Spec, { type: 'checks' }> }) {
  const items = spec.items.filter(Array.isArray).slice(0, 16)
  const passed = items.filter(([, state]) => STATES[words(state).toLowerCase()] === 'pass').length
  return (
    <div className="yl-vis__checks">
      <span className="yl-vis__tally">
        {passed} of {items.length} passed
      </span>
      {items.map(([name, state, detail], i) => {
        const look = STATES[words(state).toLowerCase()] ?? 'skip'
        return (
          <div key={i} className="yl-vis__check" data-state={look} style={lag(i, 40)}>
            <span className="yl-vis__mark">
              {look === 'pass' ? (
                <TaskDoneIcon size={14} />
              ) : look === 'fail' ? (
                <FailedIcon size={14} />
              ) : look === 'run' ? (
                <RunningIcon kind="chase" />
              ) : (
                <SkippedIcon size={14} />
              )}
            </span>
            <span className="yl-vis__name">{words(name)}</span>
            {detail && <span className="yl-vis__note">{words(detail)}</span>}
          </div>
        )
      })}
    </div>
  )
}

function Share({ spec }: { spec: Extract<Spec, { type: 'share' }> }) {
  const items = pairs(spec.items)
    .filter(([, n]) => n > 0)
    .slice(0, 6)
  const total = items.reduce((sum, [, n]) => sum + n, 0) || 1
  return (
    <div className="yl-vis__share">
      <div className="yl-vis__split">
        {items.map(([label, n], i) => (
          <span
            key={i}
            className="yl-vis__part"
            title={words(label)}
            style={{ flexGrow: n, '--yl-vis-shade': SHADES[i] } as CSSProperties}
          />
        ))}
      </div>
      <div className="yl-vis__legend">
        {items.map(([label, n], i) => (
          <div
            key={i}
            className="yl-vis__key"
            style={{ ...lag(i, 45), '--yl-vis-shade': SHADES[i] } as CSSProperties}
          >
            <span className="yl-vis__swatch" />
            <span className="yl-vis__name">{words(label)}</span>
            <span className="yl-vis__note">
              {spec.unit ? number(n, spec.unit) : `${Math.round((n / total) * 100)}%`}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Heat({ spec }: { spec: Extract<Spec, { type: 'heat' }> }) {
  const values = spec.items.filter((n) => Number.isFinite(n)).slice(0, 371)
  const cols = Math.max(1, Math.min(53, Math.round(spec.cols ?? 7)))
  const top = Math.max(...values, 0) || 1
  const level = (n: number) => (n <= 0 ? 0 : Math.min(4, Math.ceil((n / top) * 4)))
  return (
    <div className="yl-vis__heat">
      <div className="yl-vis__cells" style={{ '--yl-vis-cols': cols } as CSSProperties}>
        {values.map((n, i) => (
          <span
            key={i}
            className="yl-vis__cell"
            data-level={level(n)}
            title={String(n)}
            style={lag(i % cols, 22)}
          />
        ))}
      </div>
      <div className="yl-vis__scale">
        Less
        {[0, 1, 2, 3, 4].map((n) => (
          <span key={n} className="yl-vis__cell" data-level={n} />
        ))}
        More
      </div>
    </div>
  )
}

const DRAW = {
  bars: Bars,
  stats: Stats,
  steps: Steps,
  compare: Compare,
  tree: Tree,
  ring: Ring,
  line: Line,
  timeline: Timeline,
  checks: Checks,
  share: Share,
  heat: Heat,
  ...MORE,
} as Record<string, (props: { spec: never }) => ReactNode>

export function Visual({ source, open }: { source: string; open: boolean }) {
  const spec = parseVisual(source)
  if (!spec)
    return open ? (
      <div className="yl-vis yl-vis--drawing" aria-label="Drawing a visual">
        <div className="yl-vis__card">
          <span className="yl-vis__ghost" />
          <span className="yl-vis__ghost" />
          <span className="yl-vis__ghost" />
        </div>
      </div>
    ) : null
  const Draw = DRAW[spec.type]!
  return (
    <figure className="yl-vis" data-type={spec.type}>
      <div className="yl-vis__card">
        {spec.title && <figcaption className="yl-vis__title">{spec.title}</figcaption>}
        <Draw spec={spec as never} />
      </div>
      {spec.note && <p className="yl-vis__foot">{spec.note}</p>}
    </figure>
  )
}
