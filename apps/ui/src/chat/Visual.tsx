import {
  Component,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { FailedIcon, FileIcon, RunningIcon, SkippedIcon, TaskDoneIcon } from '../icons'
import { CheckIcon, FolderIcon } from '../pages/NavIcons'
import { CodeBlock } from './CodeBlock'
import { beyond, lag, lookup, number, pairs, SHADES, toNumber, words } from './visualKit'
import { MORE } from './VisualKinds'
import { parseVisual, visualLines, type Spec } from './visualSpec'

export { parseVisual }

type Cell = string | number | boolean | null
type Of<T> = { spec: Spec & T }

function More({ items, most }: { items: unknown; most: number }) {
  const n = beyond(items, most)
  return n > 0 ? <p className="yl-vis__more">{n} more not shown</p> : null
}

function Bars({ spec }: Of<{ items: unknown }>) {
  const items = pairs(spec.items)
  const top = Math.max(...items.map(([, n]) => Math.abs(n)), 0) || 1
  return (
    <>
      <div className="yl-vis__bars">
        {items.slice(0, 16).map(([label, n], i) => (
          <div key={i} className="yl-vis__bar" style={lag(i, 45)}>
            <span className="yl-vis__label">{label}</span>
            <span className="yl-vis__track">
              <span
                className="yl-vis__fill"
                data-neg={n < 0 || undefined}
                style={{ width: `${(Math.abs(n) / top) * 100}%` }}
              />
            </span>
            <span className="yl-vis__value">{number(n, spec.unit)}</span>
          </div>
        ))}
      </div>
      <More items={items} most={16} />
    </>
  )
}

function spark(trend: unknown) {
  const values = (Array.isArray(trend) ? trend : [])
    .map(toNumber)
    .filter((n): n is number => n !== null)
    .slice(-40)
  if (values.length < 2) return ''
  const low = Math.min(...values)
  const span = Math.max(...values) - low || 1
  return values
    .map((n, i) => `${(i / (values.length - 1)) * 100},${22 - ((n - low) / span) * 20}`)
    .join(' ')
}

function Stats({ spec }: Of<{ items: unknown[] }>) {
  const items = spec.items.filter(Array.isArray) as [unknown, unknown, unknown?, unknown?][]
  return (
    <div className="yl-vis__stats">
      {items.slice(0, 8).map(([label, value, change, trend], i) => {
        const note = words(change)
        const way = /^\s*[+↑]/.test(note) ? 'up' : /^\s*[-−↓]/.test(note) ? 'down' : ''
        const n = typeof value === 'number' ? toNumber(value) : null
        const path = spark(trend)
        return (
          <div key={i} className="yl-vis__stat" style={lag(i, 50)}>
            <span className="yl-vis__big">{n === null ? words(value) || '–' : number(n)}</span>
            {path && (
              <svg
                className="yl-vis__spark"
                viewBox="0 0 100 24"
                preserveAspectRatio="none"
                aria-hidden
              >
                <polyline points={path} />
              </svg>
            )}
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

const STEP: Record<string, string> = {
  done: 'done',
  pass: 'done',
  passed: 'done',
  now: 'now',
  doing: 'now',
  running: 'now',
  current: 'now',
  next: 'next',
  todo: 'next',
  pending: 'next',
  fail: 'fail',
  failed: 'fail',
  blocked: 'fail',
  skip: 'skip',
  skipped: 'skip',
}

function Steps({ spec }: Of<{ items: unknown[] }>) {
  const states = spec.items.map((item) => (Array.isArray(item) ? lookup(STEP, item[2]) : undefined))
  const stated = states.some(Boolean)
  return (
    <>
      <ol className="yl-vis__steps" data-states={stated || undefined}>
        {spec.items.slice(0, 12).map((item, i) => {
          const [head, detail] = Array.isArray(item) ? item : [item, '']
          const state = states[i]
          return (
            <li key={i} className="yl-vis__step" data-state={state} style={lag(i, 60)}>
              <span className="yl-vis__num" role={state ? 'img' : undefined} aria-label={state}>
                {state === 'done' ? <CheckIcon size={12} /> : i + 1}
              </span>
              <span className="yl-vis__says">
                <span className="yl-vis__head">{words(head)}</span>
                {words(detail) && <span className="yl-vis__detail">{words(detail)}</span>}
              </span>
            </li>
          )
        })}
      </ol>
      <More items={spec.items} most={12} />
    </>
  )
}

function Mark({ value }: { value: Cell }): ReactNode {
  if (value === true || value === 'yes' || value === '✓')
    return (
      <span className="yl-vis__yes" role="img" aria-label="Yes">
        <CheckIcon size={12} />
      </span>
    )
  if (value === false || value === 'no' || value === '✗')
    return <span className="yl-vis__no" role="img" aria-label="No" />
  if (typeof value === 'number') return number(value)
  return words(value)
}

function Compare({ spec }: Of<{ cols: unknown[]; rows: unknown[] }>) {
  const cols = spec.cols.slice(0, 5)
  const rows = spec.rows.filter(Array.isArray) as Cell[][]
  return (
    <>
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
            {rows.slice(0, 14).map((row, i) => (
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
      <More items={rows} most={14} />
    </>
  )
}

function Tree({ spec }: Of<{ items: unknown[] }>) {
  return (
    <>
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
              {words(note) && <span className="yl-vis__note">{words(note)}</span>}
            </div>
          )
        })}
      </div>
      <More items={spec.items} most={40} />
    </>
  )
}

function Ring({ spec }: Of<{ items: unknown }>) {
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
              <span className="yl-vis__label">{label}</span>
            </div>
          )
        })}
    </div>
  )
}

function Line({ spec }: Of<{ items: unknown }>) {
  const items = pairs(spec.items).slice(0, 60)
  const values = items.map(([, n]) => n)
  const first = values[0] ?? 0
  const last = values[values.length - 1] ?? 0
  if (items.length < 2)
    return (
      <div className="yl-vis__line">
        <div className="yl-vis__line-head">
          <span className="yl-vis__big">{number(last, spec.unit)}</span>
          <span className="yl-vis__label">{items[0]?.[0]}</span>
        </div>
      </div>
    )
  const low = Math.min(...values)
  const high = Math.max(...values)
  const span = high - low || 1
  const at = values.map((n, i) => [(i / (values.length - 1)) * 100, 36 - ((n - low) / span) * 32])
  const line = at.map(([x, y]) => `${x},${y}`).join(' ')
  const [endX, endY] = at[at.length - 1]!
  const change = first ? ((last - first) / Math.abs(first)) * 100 : 0
  return (
    <div className="yl-vis__line">
      <div className="yl-vis__line-head">
        <span className="yl-vis__big">{number(last, spec.unit)}</span>
        {first !== 0 && Math.round(change) !== 0 && (
          <span className="yl-vis__delta" data-way={change > 0 ? 'up' : 'down'}>
            {change > 0 ? '↑' : '↓'} {number(Math.abs(Math.round(change)))}%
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
        <span>{items[0]![0]}</span>
        <span>{items[items.length - 1]![0]}</span>
      </div>
    </div>
  )
}

function Timeline({ spec }: Of<{ items: unknown[] }>) {
  return (
    <>
      <ol className="yl-vis__times">
        {spec.items.slice(0, 14).map((item, i) => {
          const [time, what, detail] = Array.isArray(item) ? item : ['', item, '']
          return (
            <li key={i} className="yl-vis__time" style={lag(i, 55)}>
              <span className="yl-vis__when">{words(time)}</span>
              <span className="yl-vis__pin" />
              <span className="yl-vis__says">
                <span className="yl-vis__head">{words(what)}</span>
                {words(detail) && <span className="yl-vis__detail">{words(detail)}</span>}
              </span>
            </li>
          )
        })}
      </ol>
      <More items={spec.items} most={14} />
    </>
  )
}

const STATES: Record<string, string> = {
  pass: 'pass',
  passed: 'pass',
  ok: 'pass',
  done: 'pass',
  success: 'pass',
  fail: 'fail',
  failed: 'fail',
  error: 'fail',
  skip: 'skip',
  skipped: 'skip',
  pending: 'skip',
  run: 'run',
  running: 'run',
}

const SAID: Record<string, string> = {
  pass: 'passed',
  fail: 'failed',
  skip: 'skipped',
  run: 'running',
}

function Checks({ spec }: Of<{ items: unknown[] }>) {
  const all = spec.items.filter(Array.isArray) as [unknown, unknown, unknown?][]
  const passed = all.filter(([, state]) => lookup(STATES, state) === 'pass').length
  return (
    <div className="yl-vis__checks">
      <span className="yl-vis__tally">
        {passed} of {all.length} passed
      </span>
      {all.slice(0, 16).map(([name, state, detail], i) => {
        const look = lookup(STATES, state) ?? 'skip'
        return (
          <div key={i} className="yl-vis__check" data-state={look} style={lag(i, 40)}>
            <span className="yl-vis__mark" role="img" aria-label={SAID[look]}>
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
            {words(detail) && <span className="yl-vis__note">{words(detail)}</span>}
          </div>
        )
      })}
      <More items={all} most={16} />
    </div>
  )
}

function Share({ spec }: Of<{ items: unknown }>) {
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
            title={label}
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
            <span className="yl-vis__name">{label}</span>
            <span className="yl-vis__note">
              {spec.unit ? number(n, spec.unit) : `${Math.round((n / total) * 100)}%`}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Heat({ spec }: Of<{ items: unknown[]; cols?: unknown }>) {
  const values = spec.items
    .map(toNumber)
    .filter((n): n is number => n !== null)
    .slice(0, 371)
  const cols = Math.max(1, Math.min(53, Math.round(toNumber(spec.cols) ?? 7)))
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

const PICTURES = new Set([
  'bars',
  'ring',
  'line',
  'share',
  'heat',
  'columns',
  'lines',
  'donut',
  'gauge',
  'range',
  'funnel',
  'matrix',
  'sequence',
])

function Broken({ source }: { source: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="yl-vis-broken">
      <p className="yl-vis-broken__line">
        <span>This visual could not be drawn.</span>
        <button
          type="button"
          className="yl-vis-broken__show yl-hov"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide source' : 'Show source'}
        </button>
      </p>
      {open && <CodeBlock lang="json" text={source} closed />}
    </div>
  )
}

class Guard extends Component<{ source: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? <Broken source={this.props.source} /> : this.props.children
  }
}

const ROW = /\]\s*,\s*\[/g

function Drawing({ source }: { source: string }) {
  const title = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(source)?.[1]
  const rows = Math.max(2, Math.min(10, (source.match(ROW)?.length ?? 0) + 1))
  return (
    <div className="yl-vis__card" aria-hidden>
      {title && <span className="yl-vis__title">{title.replace(/\\(.)/g, '$1')}</span>}
      <span className="yl-vis__ghosts">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} className="yl-vis__ghost" />
        ))}
      </span>
    </div>
  )
}

const TEXTISH =
  '.yl-vis__label, .yl-vis__name, .yl-vis__head, .yl-vis__detail, .yl-vis__note, .yl-vis__col-label, .yl-vis__when, .yl-vis__table th, .yl-vis__table td'

function Body({ spec }: { spec: Spec }) {
  const Draw = DRAW[spec.type]!
  const picture = PICTURES.has(spec.type)
  return (
    <>
      <div className="yl-vis__card">
        {spec.title && <figcaption className="yl-vis__title">{spec.title}</figcaption>}
        <div className="yl-vis__body" aria-hidden={picture || undefined}>
          <Draw spec={spec as never} />
        </div>
        {picture && (
          <ul className="yl-sr">
            {visualLines(spec).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
      </div>
      {spec.note && <p className="yl-vis__foot">{spec.note}</p>}
    </>
  )
}

export function Visual({ source, open }: { source: string; open: boolean }) {
  const [born] = useState(open)
  const box = useRef<HTMLElement>(null)
  const spec = parseVisual(source)
  const drawn = spec !== null
  useLayoutEffect(() => {
    if (!drawn || open) return
    for (const el of box.current?.querySelectorAll<HTMLElement>(TEXTISH) ?? [])
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
        el.title = el.textContent ?? ''
  }, [drawn, open])
  if (!spec && !open) return <Broken source={source} />
  return (
    <Guard source={source}>
      <figure
        ref={box}
        className="yl-vis"
        data-type={spec?.type}
        data-drawing={spec ? undefined : ''}
        data-still={!born || undefined}
        aria-busy={spec ? undefined : true}
        aria-label={spec ? spec.title || undefined : 'Drawing a visual'}
      >
        {spec ? <Body spec={spec} /> : <Drawing source={source} />}
      </figure>
    </Guard>
  )
}
