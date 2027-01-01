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
import { Change, LineChart, Spark } from './visualChart'
import { beyond, lag, lookup, number, pairs, SHADES, toNumber, words } from './visualKit'
import { MORE } from './VisualKinds'
import { Actions, Countdown, Headline, places } from './VisualMix'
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
            <span
              className="yl-vis__fill"
              data-neg={n < 0 || undefined}
              data-top={Math.abs(n) === top || undefined}
              style={{ width: `${(Math.abs(n) / top) * 100}%` }}
            />
            <span className="yl-vis__label">{label}</span>
            <span className="yl-vis__value">{number(n, spec.unit)}</span>
          </div>
        ))}
      </div>
      <More items={items} most={16} />
    </>
  )
}

const trendOf = (trend: unknown) =>
  (Array.isArray(trend) ? trend : [])
    .map(toNumber)
    .filter((n): n is number => n !== null)
    .slice(-40)

function Stats({ spec }: Of<{ items: unknown[] }>) {
  const items = spec.items.filter(Array.isArray) as [
    unknown,
    unknown,
    unknown?,
    unknown?,
    unknown?,
  ][]
  const shown = items.slice(0, 8)
  return (
    <div className="yl-vis__stats" data-n={shown.length}>
      {shown.map(([label, value, change, trend, better], i) => {
        const note = words(change)
          .replace(/^\s*[↑↓]\s*/, (m) => (m.includes('↓') ? '-' : '+'))
          .trim()
        const way = /^[+]/.test(note) ? 'up' : /^[-−]/.test(note) ? 'down' : ''
        const n = typeof value === 'number' ? toNumber(value) : null
        const values = trendOf(trend)
        return (
          <div key={i} className="yl-vis__stat" style={lag(i, 50)}>
            <span className="yl-vis__label">{words(label)}</span>
            <span className="yl-vis__big">{n === null ? words(value) || '–' : number(n)}</span>
            {note && (
              <Change way={way} better={better ?? spec['better']}>
                {way ? note.replace(/^[+\-−]\s*/, '') : note}
              </Change>
            )}
            {values.length > 1 && <Spark values={values} />}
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
  // The latest value and its change since the start only when the visual says which way is
  // better: for most lines (partial sums, a curve) a percent change means nothing.
  const wants = /^(lower|higher)$/i.test(words(spec['better']))
  const change = first ? ((last - first) / Math.abs(first)) * 100 : 0
  return (
    <div className="yl-vis__line">
      {wants && (
        <div className="yl-vis__line-head">
          <span className="yl-vis__big">{number(last, spec.unit)}</span>
          {first !== 0 && Math.round(change) !== 0 && (
            <Change way={change > 0 ? 'up' : 'down'} better={spec['better']}>
              {number(Math.abs(Math.round(change)))}%
            </Change>
          )}
          <span className="yl-vis__since">since {items[0]![0]}</span>
        </div>
      )}
      <LineChart
        labels={items.map(([label]) => label)}
        series={[{ name: spec.title || 'Value', values }]}
        unit={spec.unit}
      />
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

/** Up to this many checks are counted at a glance. */
const COUNTED = 5

function Checks({ spec }: Of<{ items: unknown[] }>) {
  const all = spec.items.filter(Array.isArray) as [unknown, unknown, unknown?][]
  const passed = all.filter(([, state]) => lookup(STATES, state) === 'pass').length
  return (
    <div className="yl-vis__checks">
      {all.length > COUNTED && (
        <span className="yl-vis__tally">
          {passed} of {all.length} passed
        </span>
      )}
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

/** Several visuals in one, as tiles (VisualMix.tsx). Buttons stand in the headline it starts with. */
function Mix({ spec }: Of<{ items: Spec[] }>) {
  const at = places(spec.items)
  const leads = spec.items[0]!.type === 'headline'
  return (
    <div className="yl-vis__mix">
      {spec.items.map((one, i) => {
        const Draw = DRAW[one.type]!
        return (
          <section
            key={i}
            className="yl-vis__tile"
            data-type={one.type}
            data-place={at[i]}
            style={lag(i, 50)}
          >
            {one.title && <div className="yl-vis__tile-title">{one.title}</div>}
            <div className="yl-vis__body">
              <Draw spec={one as never} />
            </div>
            {one.note && <div className="yl-vis__tile-note">{one.note}</div>}
            {i === 0 && leads && spec.do && <Actions labels={spec.do} />}
          </section>
        )
      })}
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
  mix: Mix,
  headline: Headline,
  countdown: Countdown,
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

/**
 * Charts appear once, whole and at their final size: the drawing fades in as one picture, and
 * nothing in it grows, draws itself or gains its labels afterwards (a bar caught growing reads
 * as a wrong value). Styles: chat.css (`.yl-vis[data-whole]`).
 */
const WHOLE = new Set([...PICTURES, 'stats'])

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

/** The drawn height of the chart kinds (title, plot and padding), for the ghost while one arrives. */
const GHOST: Record<string, number> = { line: 244, lines: 278, columns: 264 }
/** The line's headline (latest value, change, "since"), measured: 288 px drawn against 244. */
const HEADLINE = 44

function Drawing({ source }: { source: string }) {
  const title = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(source)?.[1]
  const rows = Math.max(2, Math.min(10, (source.match(ROW)?.length ?? 0) + 1))
  // A chart's height is known before its numbers are: keep it from the start, so the reply
  // below does not jump when the drawing replaces the ghost.
  const kind = /"type"\s*:\s*"(\w+)"/.exec(source)?.[1]?.toLowerCase() ?? ''
  // A line that says which way is better draws its latest value above the plot (Line below).
  const headline = kind === 'line' && /"better"\s*:\s*"(lower|higher)"/i.test(source)
  const tall = Object.hasOwn(GHOST, kind) ? GHOST[kind]! + (headline ? HEADLINE : 0) : undefined
  return (
    <div className="yl-vis__card" aria-hidden style={tall ? { minHeight: tall } : undefined}>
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
  const inLead =
    spec.type === 'mix' && (spec['items'] as Spec[] | undefined)?.[0]?.type === 'headline'
  const buttons = inLead ? undefined : spec.do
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
      {(spec.note || buttons) && (
        <div className="yl-vis__foot">
          {spec.note && <span className="yl-vis__foot-note">{spec.note}</span>}
          {buttons && <Actions labels={buttons} />}
        </div>
      )}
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
        data-whole={(spec && WHOLE.has(spec.type)) || undefined}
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
