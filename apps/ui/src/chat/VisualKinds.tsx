import { useContext, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { glideHeight } from '../glide'
import { CopyIcon, TaskDoneIcon, WarningIcon, InfoIcon } from '../icons'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'
import { MEASURED } from './follow'
import {
  beyond,
  lag,
  list,
  number,
  pairs,
  reply,
  shade,
  toNumber,
  VisualAnswer,
  words,
} from './visualKit'
import { copyText } from '../clipboard'
import { Change, ColumnChart, LineChart, seriesName } from './visualChart'

const GLIDE = 'cubic-bezier(0.25, 1, 0.5, 1)'

type Spec = Record<string, unknown> & { unit?: string }
type Props = { spec: Spec }

const num = (value: unknown) => toNumber(value) ?? 0

function More({ items, most }: { items: unknown; most: number }) {
  const n = beyond(items, most)
  return n > 0 ? <p className="yl-vis__more">{n} more not shown</p> : null
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="yl-vis__copy yl-hov"
      aria-label={done ? 'Copied' : `Copy ${text}`}
      onClick={() => {
        // Its tick only once the clipboard has it (a write can be refused).
        void copyText(text).then(
          () => {
            setDone(true)
            window.setTimeout(() => setDone(false), 1400)
          },
          () => {},
        )
      }}
    >
      {done ? <CheckIcon size={12} /> : <CopyIcon size={13} />}
    </button>
  )
}

export function Columns({ spec }: Props) {
  return <ColumnChart items={pairs(spec['items']).slice(0, 24)} unit={spec.unit} />
}

export function Lines({ spec }: Props) {
  const cols = list<string>(spec['cols'], 60)
  const series = list<[string, number[]]>(spec['series'], 4).filter(
    (one) => Array.isArray(one) && Array.isArray(one[1]),
  )
  const [hidden, setHidden] = useState<number[]>([])
  return (
    <div className="yl-vis__lines">
      <div className="yl-vis__legend yl-vis__legend--row">
        {series.map(([name], i) => (
          <button
            key={i}
            type="button"
            className="yl-vis__key yl-vis__toggle yl-hov"
            data-i={i}
            aria-pressed={!hidden.includes(i)}
            onClick={() =>
              setHidden((was) => (was.includes(i) ? was.filter((one) => one !== i) : [...was, i]))
            }
          >
            <span className="yl-vis__stroke-key" />
            <span className="yl-vis__name">{words(name)}</span>
          </button>
        ))}
      </div>
      <LineChart
        labels={cols.map(words)}
        series={series.map(([name, values], i) => ({
          name: seriesName(name, i),
          values: values.map(toNumber),
        }))}
        unit={spec.unit}
        hidden={hidden}
      />
    </div>
  )
}

export function Donut({ spec }: Props) {
  const items = pairs(spec['items'])
    .filter(([, n]) => n > 0)
    .slice(0, 6)
  const total = items.reduce((sum, [, n]) => sum + n, 0) || 1
  const [lit, setLit] = useState<number | null>(null)
  const starts = items.map((_, i) =>
    items.slice(0, i).reduce((sum, [, n]) => sum + (n / total) * 100, 0),
  )
  const shown = lit === null ? null : items[lit]
  return (
    <div className="yl-vis__donut">
      <span className="yl-vis__dial yl-vis__dial--big">
        <svg viewBox="0 0 64 64" aria-hidden onPointerLeave={() => setLit(null)}>
          {items.map(([, n], i) => {
            const share = (n / total) * 100
            const from = starts[i]!
            return (
              <circle
                key={i}
                className="yl-vis__slice"
                data-dim={lit !== null && lit !== i ? '' : undefined}
                cx="32"
                cy="32"
                r="24"
                pathLength={100}
                style={
                  {
                    ...shade(i),
                    strokeDasharray: `${Math.max(share - 1.2, 0.4)} 100`,
                    strokeDashoffset: -from,
                  } as CSSProperties
                }
                onPointerEnter={() => setLit(i)}
              />
            )
          })}
        </svg>
        <span className="yl-vis__center">
          <b>{shown ? `${Math.round((shown[1] / total) * 100)}%` : number(total, spec.unit)}</b>
          <span>{shown ? words(shown[0]) : words(spec['label'] ?? 'Total')}</span>
        </span>
      </span>
      <div className="yl-vis__legend">
        {items.map(([label, n], i) => (
          <div
            key={i}
            className="yl-vis__key"
            data-dim={lit !== null && lit !== i ? '' : undefined}
            style={{ ...lag(i, 45), ...shade(i) }}
            onPointerEnter={() => setLit(i)}
            onPointerLeave={() => setLit(null)}
          >
            <span className="yl-vis__swatch" />
            <span className="yl-vis__name">{words(label)}</span>
            <span className="yl-vis__note">{number(n, spec.unit)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Gauge({ spec }: Props) {
  const max = num(spec['max']) || 100
  const value = num(spec['value'])
  const share = Math.max(0, Math.min(100, (value / max) * 100))
  return (
    <div className="yl-vis__gauge">
      <svg viewBox="0 0 120 66" aria-hidden>
        <path className="yl-vis__ring-track" d="M10 60 A50 50 0 0 1 110 60" pathLength={100} />
        <path
          className="yl-vis__ring-arc"
          d="M10 60 A50 50 0 0 1 110 60"
          pathLength={100}
          style={{ strokeDasharray: `${share} 100` }}
        />
      </svg>
      <span className="yl-vis__big">{number(value, spec.unit)}</span>
      <span className="yl-vis__label">
        {words(spec['label'] ?? '')}
        {spec['max'] !== undefined && ` · of ${number(max, spec.unit)}`}
      </span>
    </div>
  )
}

export function Progress({ spec }: Props) {
  return (
    <>
      <div className="yl-vis__progress">
        {list<[string, number, number]>(spec['items'], 12).map((item, i) => {
          const [label, done, total] = Array.isArray(item) ? item : [String(item), 0, 1]
          const whole = num(total) || 100
          const share = Math.max(0, Math.min(100, (num(done) / whole) * 100))
          return (
            <div key={i} className="yl-vis__prog" style={lag(i, 45)}>
              <span className="yl-vis__prog-top">
                <span className="yl-vis__name">{words(label)}</span>
                <span className="yl-vis__note">
                  {total === undefined
                    ? `${Math.round(share)}%`
                    : `${number(num(done))} of ${number(whole)}`}
                </span>
              </span>
              <span className="yl-vis__track">
                <span
                  className="yl-vis__fill"
                  data-done={share >= 100 || undefined}
                  style={{ width: `${share}%` }}
                />
              </span>
            </div>
          )
        })}
      </div>
      <More items={spec['items']} most={12} />
    </>
  )
}

export function Range({ spec }: Props) {
  const items = list<unknown[]>(spec['items'], 12).flatMap((one): [string, number, number][] => {
    if (!Array.isArray(one)) return []
    const a = toNumber(one[1])
    const b = toNumber(one[2])
    return a === null || b === null ? [] : [[words(one[0]), Math.min(a, b), Math.max(a, b)]]
  })
  const low = Math.min(...items.map(([, a]) => a), 0)
  const high = Math.max(...items.map(([, , b]) => b), 1)
  const span = high - low || 1
  return (
    <div className="yl-vis__bars">
      {items.map(([label, a, b], i) => (
        <div key={i} className="yl-vis__bar" style={lag(i, 45)}>
          <span className="yl-vis__label">{words(label)}</span>
          <span className="yl-vis__track">
            <span
              className="yl-vis__fill yl-vis__span"
              style={{
                marginLeft: `${((a - low) / span) * 100}%`,
                width: `${((b - a) / span) * 100}%`,
              }}
            />
          </span>
          <span className="yl-vis__value">
            {number(a)}–{number(b, spec.unit)}
          </span>
        </div>
      ))}
    </div>
  )
}

export function Funnel({ spec }: Props) {
  const items = pairs(spec['items']).slice(0, 8)
  const first = items[0]?.[1] ?? 0
  const top = Math.max(...items.map(([, n]) => n), 0) || 1
  return (
    <div className="yl-vis__funnel">
      {items.map(([label, n], i) => (
        <div key={i} className="yl-vis__stage" style={lag(i, 60)}>
          <span
            className="yl-vis__stage-bar"
            style={{ width: `${Math.min(100, Math.max(8, (n / top) * 100))}%`, ...shade(i) }}
          >
            <span>{number(n, spec.unit)}</span>
          </span>
          <span className="yl-vis__name">{words(label)}</span>
          <span className="yl-vis__note">
            {i === 0 || first <= 0 ? '' : `${number(Math.round((n / first) * 100))}%`}
          </span>
        </div>
      ))}
    </div>
  )
}

export function Scores({ spec }: Props) {
  const out = num(spec['max']) || 10
  return (
    <div className="yl-vis__scores">
      {list<[string, number, string?]>(spec['items'], 10).map((item, i) => {
        const [label, score, note] = Array.isArray(item) ? item : [String(item), 0]
        return (
          <div key={i} className="yl-vis__score" style={lag(i, 45)}>
            <span className="yl-vis__says">
              <span className="yl-vis__head">{words(label)}</span>
              {note && <span className="yl-vis__detail">{words(note)}</span>}
            </span>
            <span className="yl-vis__pips" aria-label={`${num(score)} of ${out}`}>
              {Array.from({ length: Math.min(out, 10) }, (_, p) => (
                <span
                  key={p}
                  data-on={p < Math.round((num(score) / out) * Math.min(out, 10)) || undefined}
                />
              ))}
            </span>
            <span className="yl-vis__value">{number(num(score))}</span>
          </div>
        )
      })}
    </div>
  )
}

export function Facts({ spec }: Props) {
  return (
    <>
      <dl className="yl-vis__kv">
        {list<[string, unknown]>(spec['items'], 16).map((item, i) => (
          <div key={i} style={lag(i, 30)}>
            <dt>{words(Array.isArray(item) ? item[0] : item)}</dt>
            <dd>{words(Array.isArray(item) ? item[1] : '')}</dd>
          </div>
        ))}
      </dl>
      <More items={spec['items']} most={16} />
    </>
  )
}

export function Keys({ spec }: Props) {
  return (
    <div className="yl-vis__kv yl-vis__keys">
      {list<[string, string]>(spec['items'], 16).map((item, i) => (
        <div key={i} style={lag(i, 30)}>
          <span className="yl-vis__caps">
            {words(Array.isArray(item) ? item[0] : item)
              .split(/\s+|\+/)
              .filter(Boolean)
              .map((key, k) => (
                <kbd key={k} className="yl-dd__key">
                  {key}
                </kbd>
              ))}
          </span>
          <span className="yl-vis__name">{words(Array.isArray(item) ? item[1] : '')}</span>
        </div>
      ))}
    </div>
  )
}

export function Commands({ spec }: Props) {
  return (
    <div className="yl-vis__cmds">
      {list<[string, string?]>(spec['items'], 10).map((item, i) => {
        const [line, note] = Array.isArray(item) ? item : [String(item), '']
        return (
          <div key={i} className="yl-vis__cmd" style={lag(i, 40)}>
            <span className="yl-vis__prompt">$</span>
            <code>{words(line)}</code>
            {words(note) && <span className="yl-vis__note">{words(note)}</span>}
            <Copy text={words(line)} />
          </div>
        )
      })}
    </div>
  )
}

export function Files({ spec }: Props) {
  return (
    <div className="yl-vis__files">
      {list<[string, number, number]>(spec['items'], 20).map((item, i) => {
        const [path, adds, dels] = Array.isArray(item) ? item : [String(item), 0, 0]
        const whole = num(adds) + num(dels) || 1
        const plus = Math.round((num(adds) / whole) * 5)
        const name = words(path).split('/').pop() ?? ''
        const folder = words(path).slice(0, -name.length).replace(/\/$/, '')
        return (
          <div key={i} className="yl-vis__file" style={lag(i, 30)}>
            <span className="yl-vis__name">{name}</span>
            <span className="yl-vis__folder">{folder}</span>
            <span className="yl-vis__counts">
              {num(adds) > 0 && <span data-add="">+{num(adds)}</span>}
              {num(dels) > 0 && <span data-del="">−{num(dels)}</span>}
            </span>
            <span className="yl-vis__blocks" aria-hidden>
              {[0, 1, 2, 3, 4].map((b) => (
                <span key={b} data-kind={b < plus ? 'add' : 'del'} />
              ))}
            </span>
          </div>
        )
      })}
      <More items={spec['items']} most={20} />
    </div>
  )
}

const opOf = (line: string) => (line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'same')

export function Diff({ spec }: Props) {
  const lines = list<string>(spec['items'] ?? spec['lines'], 60).map(words)
  const numbered = lines.map((line, i) => {
    const earlier = lines.slice(0, i)
    return {
      line,
      op: opOf(line),
      before: earlier.filter((one) => opOf(one) !== 'add').length + (opOf(line) !== 'add' ? 1 : 0),
      after: earlier.filter((one) => opOf(one) !== 'del').length + (opOf(line) !== 'del' ? 1 : 0),
    }
  })
  return (
    <div className="yl-vis__diff">
      {numbered.map(({ line, op, before, after }, i) => {
        return (
          <div key={i} className="yl-vis__dl" data-op={op}>
            <span className="yl-vis__dn">{op === 'add' ? '' : before}</span>
            <span className="yl-vis__dn">{op === 'del' ? '' : after}</span>
            <code>{line.slice(op === 'same' && line[0] !== ' ' ? 0 : 1) || ' '}</code>
          </div>
        )
      })}
      <More items={spec['items'] ?? spec['lines']} most={60} />
    </div>
  )
}

export function Callout({ spec }: Props) {
  const tone = spec['tone'] === 'warn' ? 'warn' : spec['tone'] === 'tip' ? 'tip' : 'note'
  return (
    <div className="yl-vis__callout" data-tone={tone}>
      <span className="yl-vis__callout-icon">
        {tone === 'warn' ? (
          <WarningIcon size={16} />
        ) : tone === 'tip' ? (
          <TaskDoneIcon size={16} />
        ) : (
          <InfoIcon size={16} />
        )}
      </span>
      <span className="yl-vis__says">
        <span className="yl-vis__head">
          {words(spec['head'] ?? (tone === 'warn' ? 'Careful' : tone === 'tip' ? 'Tip' : 'Note'))}
        </span>
        <span className="yl-vis__detail">{words(spec['text'])}</span>
      </span>
    </div>
  )
}

export function Tags({ spec }: Props) {
  const items = list<[string, number] | string>(spec['items'], 30)
  const weights = items.map((item) => (Array.isArray(item) ? num(item[1]) : 1))
  const top = Math.max(...weights, 1)
  return (
    <div className="yl-vis__tags">
      {items.map((item, i) => (
        <span
          key={i}
          className="yl-vis__tag"
          data-weight={Math.ceil((weights[i]! / top) * 3)}
          style={lag(i, 25)}
        >
          {words(Array.isArray(item) ? item[0] : item)}
          {Array.isArray(item) && <em>{number(num(item[1]))}</em>}
        </span>
      ))}
    </div>
  )
}

export function Flow({ spec }: Props) {
  const items = list<string | [string, string]>(spec['items'], 10)
  // A flow that does not fit on one line runs down instead of wrapping: a wrapped row ends in
  // an arrow that points at nothing. The width it needs is measured once, laid out in a row.
  const row = useRef<HTMLDivElement>(null)
  const need = useRef(0)
  const [down, setDown] = useState(false)
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const check = () => {
      if (!need.current)
        need.current = [...el.children].reduce((sum, kid) => sum + kid.scrollWidth, 0)
      setDown(need.current > 0 && el.clientWidth + 1 < need.current)
    }
    check()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(check)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return (
    <div ref={row} className="yl-vis__flow" data-down={down || undefined}>
      {items.map((item, i) => {
        const [head, detail] = Array.isArray(item) ? item : [item, '']
        return (
          <div key={i} className="yl-vis__node-box" style={lag(i, 80)}>
            <span className="yl-vis__box">
              <span className="yl-vis__head">{words(head)}</span>
              {detail && <span className="yl-vis__detail">{words(detail)}</span>}
            </span>
            {i < items.length - 1 && (
              <span className="yl-vis__arrow" aria-hidden>
                <svg width="20" height="10" viewBox="0 0 20 10">
                  <path
                    d="M1 5h16M13 1.5 17 5l-4 3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function Sequence({ spec }: Props) {
  const actors = list<string>(spec['actors'], 5).map(words)
  const at = (name: unknown) => Math.max(0, actors.indexOf(words(name)))
  const mid = (i: number) => ((i + 0.5) / actors.length) * 100
  return (
    <div className="yl-vis__seq" style={{ '--yl-vis-cols': actors.length } as CSSProperties}>
      <div className="yl-vis__actors">
        {actors.map((name, i) => (
          <span key={i} className="yl-vis__actor">
            {name}
          </span>
        ))}
      </div>
      <div className="yl-vis__lanes">
        {actors.map((_, i) => (
          <span key={i} className="yl-vis__lane" style={{ left: `${mid(i)}%` }} />
        ))}
        {list<[string, string, string]>(spec['items'], 14).map((item, i) => {
          if (!Array.isArray(item)) return null
          const from = at(item[0])
          const to = at(item[1])
          const left = Math.min(mid(from), mid(to))
          const width = Math.abs(mid(to) - mid(from))
          return (
            <div key={i} className="yl-vis__msg" style={lag(i, 70)}>
              <span
                className="yl-vis__msg-line"
                data-back={to < from || undefined}
                data-self={to === from || undefined}
                style={{ left: `${left}%`, width: `${width || 8}%` }}
              >
                <span className="yl-vis__msg-text">{words(item[2])}</span>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Layers({ spec }: Props) {
  return (
    <div className="yl-vis__layers">
      {list<[string, string] | string>(spec['items'], 8).map((item, i) => {
        const [head, detail] = Array.isArray(item) ? item : [item, '']
        return (
          <div key={i} className="yl-vis__layer" style={{ ...lag(i, 60), ...shade(i + 2) }}>
            <span className="yl-vis__head">{words(head)}</span>
            {detail && <span className="yl-vis__detail">{words(detail)}</span>}
          </div>
        )
      })}
    </div>
  )
}

export function Matrix({ spec }: Props) {
  const axes = list<string>(spec['axes'], 2).map(words)
  return (
    <div className="yl-vis__matrix">
      <div className="yl-vis__quad">
        <span className="yl-vis__qline" data-dir="x" />
        <span className="yl-vis__qline" data-dir="y" />
        {list<[string, number, number]>(spec['items'], 12).map((item, i) =>
          Array.isArray(item) ? (
            <span
              key={i}
              className="yl-vis__point"
              data-left={num(item[1]) > 6.5 || undefined}
              style={{
                left: `${Math.min(10, Math.max(0, num(item[1]))) * 10}%`,
                bottom: `${Math.min(10, Math.max(0, num(item[2]))) * 10}%`,
                ...lag(i, 60),
              }}
            >
              <span>{words(item[0])}</span>
            </span>
          ) : null,
        )}
      </div>
      <div className="yl-vis__axis">
        <span>{axes[0] ? `${axes[0]} →` : ''}</span>
        <span>{axes[1] ? `↑ ${axes[1]}` : ''}</span>
      </div>
    </div>
  )
}

export function Board({ spec }: Props) {
  return (
    <div className="yl-vis__board">
      {list<[string, string[]]>(spec['items'], 4).map((col, i) =>
        Array.isArray(col) ? (
          <div key={i} className="yl-vis__lane-col" style={lag(i, 70)}>
            <span className="yl-vis__lane-head">
              {words(col[0])}
              <em>{list(col[1], 20).length}</em>
            </span>
            {list<string>(col[1], 8).map((card, c) => (
              <span key={c} className="yl-vis__card-item">
                {words(card)}
              </span>
            ))}
          </div>
        ) : null,
      )}
    </div>
  )
}

const WEEK = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

export function Calendar({ spec }: Props) {
  const [year, month] = words(spec['month']).split('-').map(Number)
  const start = year && month ? new Date(year, month - 1, 1) : new Date()
  const first = (start.getDay() + 6) % 7
  const days = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
  const marks = new Map<number, string>()
  for (const item of list<unknown>(spec['items'], 31)) {
    if (typeof item === 'number') marks.set(item, '')
    else if (Array.isArray(item)) marks.set(num(item[0]), words(item[1]))
  }
  return (
    <div className="yl-vis__cal">
      <span className="yl-vis__cal-name">
        {start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
      </span>
      <div className="yl-vis__cal-grid">
        {WEEK.map((day, i) => (
          <span key={`w${i}`} className="yl-vis__cal-wd">
            {day}
          </span>
        ))}
        {Array.from({ length: first }, (_, i) => (
          <span key={`e${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1
          const note = marks.get(day)
          return (
            <span
              key={day}
              className="yl-vis__day"
              data-on={note !== undefined || undefined}
              title={note || undefined}
            >
              {day}
            </span>
          )
        })}
      </div>
      {[...marks].some(([, note]) => note) && (
        <div className="yl-vis__cal-notes">
          {[...marks]
            .filter(([, note]) => note)
            .map(([day, note]) => (
              <span key={day}>
                <b>{day}</b> {note}
              </span>
            ))}
        </div>
      )}
    </div>
  )
}

export function Tabs({ spec }: Props) {
  const items = list<[string, string]>(spec['items'], 6).filter(Array.isArray)
  const [on, setOn] = useState(0)
  const [way, setWay] = useState(0)
  const [pill, setPill] = useState<{ x: number; w: number; placed: boolean } | null>(null)
  const row = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  const body = items[on]?.[1]
  useLayoutEffect(() => {
    const tab = row.current?.querySelector<HTMLElement>(`[data-tab="${on}"]`)
    const box = row.current?.getBoundingClientRect()
    if (!tab || !box) return
    const at = tab.getBoundingClientRect()
    const x = at.left - box.left
    if (pill && Math.abs(pill.x - x) < 0.5 && Math.abs(pill.w - at.width) < 0.5) return
    setPill({ x, w: at.width, placed: pill !== null })
  })
  useLayoutEffect(() => {
    if (!panel.current) return
    height.current = glideHeight(panel.current, height.current, { duration: 320, easing: GLIDE })
    panel.current.dispatchEvent(new Event(MEASURED, { bubbles: true }))
  }, [on])
  return (
    <div className="yl-vis__tabs">
      <div ref={row} className="yl-vis__tabrow" role="tablist">
        {pill && (
          <span
            className="yl-vis__pill"
            data-instant={!pill.placed || undefined}
            style={
              {
                '--yl-pill-x': `${pill.x}px`,
                '--yl-pill-w': `${pill.w}px`,
                '--yl-pill-s': Math.max(0, pill.w - 23) / 100,
              } as CSSProperties
            }
            aria-hidden
          >
            <i data-part="start" />
            <i data-part="mid" />
            <i data-part="end" />
          </span>
        )}
        {items.map(([name], i) => (
          <button
            key={i}
            type="button"
            role="tab"
            data-tab={i}
            className="yl-vis__tab"
            aria-selected={on === i}
            onClick={() => {
              if (i === on) return
              setWay(i > on ? 1 : -1)
              setOn(i)
            }}
          >
            {words(name)}
          </button>
        ))}
      </div>
      <div ref={panel} className="yl-vis__tabpanel">
        <div
          key={on}
          className="yl-vis__tabbody"
          role="tabpanel"
          data-way={way > 0 ? 'next' : way < 0 ? 'back' : undefined}
        >
          {(Array.isArray(body) ? body : words(body).split('\n')).map(
            (line: unknown, i: number) => (
              <p key={i}>{words(line)}</p>
            ),
          )}
        </div>
      </div>
    </div>
  )
}

export function Faq({ spec }: Props) {
  const [open, setOpen] = useState<number | null>(null)
  return (
    <div className="yl-vis__faq">
      {list<[string, string]>(spec['items'], 10).map((item, i) =>
        Array.isArray(item) ? (
          <div
            key={i}
            className="yl-vis__qa"
            data-open={open === i || undefined}
            style={lag(i, 40)}
          >
            <button
              type="button"
              className="yl-vis__q yl-hov"
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
            >
              <span className="yl-vis__head">{words(item[0])}</span>
              <ChevronIcon size={12} className="yl-vis__chev" />
            </button>
            <div className="yl-acc" data-open={open === i || undefined} inert={open !== i}>
              <div className="yl-acc__inner">
                <p className="yl-vis__a">{words(item[1])}</p>
              </div>
            </div>
          </div>
        ) : null,
      )}
    </div>
  )
}

export function Choices({ spec }: Props) {
  const answer = useContext(VisualAnswer)
  const [picked, setPicked] = useState<number | null>(null)
  const items = list<[string, string] | string>(spec['items'], 6)
  const titles = items.map((item) => words(Array.isArray(item) ? item[0] : item).trim())
  const said = answer === undefined ? -1 : titles.indexOf(answer.trim())
  // A reply from another device carries only the title. Do not guess between duplicates.
  const chosen = picked ?? (said >= 0 && titles.lastIndexOf(titles[said]!) === said ? said : null)
  const closed = picked !== null || answer !== undefined
  return (
    <div className="yl-vis__choices" data-picked={closed || undefined}>
      {items.map((item, i) => {
        const [head, detail] = Array.isArray(item) ? item : [item, '']
        return (
          <button
            key={i}
            type="button"
            className="yl-vis__choice yl-hov"
            data-on={chosen === i || undefined}
            disabled={closed}
            style={lag(i, 45)}
            onClick={(e) => {
              setPicked(i)
              reply(e.currentTarget, { text: words(head) })
            }}
          >
            <span className="yl-vis__radio" aria-hidden />
            <span className="yl-vis__says">
              <span className="yl-vis__head">{words(head)}</span>
              {words(detail) && <span className="yl-vis__detail">{words(detail)}</span>}
            </span>
            {chosen === i && <span className="yl-vis__sent">Sent</span>}
          </button>
        )
      })}
    </div>
  )
}

/**
 * A few questions answered at once: each field a short text box or, with options, one pick of
 * them. Send puts "Label: answer" lines in the chat as the user's own reply (the same one action
 * a choices visual has); after that, or once the user said anything, it is closed.
 */
export function Form({ spec }: Props) {
  const answer = useContext(VisualAnswer)
  const id = useId()
  const fields = list<unknown[]>(spec['items'], 8)
    .filter(Array.isArray)
    .map((field) => ({
      // One line each, as the reply writes them.
      label: words(field[0]).replace(/\s+/g, ' '),
      options: Array.isArray(field[1])
        ? field[1].map(words).filter(Boolean).slice(0, 6)
        : Array.isArray(field[2])
          ? field[2].map(words).filter(Boolean).slice(0, 6)
          : [],
      hint: typeof field[1] === 'string' ? field[1] : '',
    }))
  const [values, setValues] = useState<string[]>(() => fields.map(() => ''))
  const [sent, setSent] = useState(false)
  const closed = sent || answer !== undefined
  const set = (i: number, value: string) =>
    setValues((was) => was.map((one, j) => (j === i ? value : one)))
  const ready = values.some((value) => value.trim())
  return (
    <form
      className="yl-vis__form"
      data-sent={closed || undefined}
      onSubmit={(e) => {
        e.preventDefault()
        if (closed || !ready) return
        setSent(true)
        reply(e.currentTarget, {
          text: fields
            .map((field, i) => (values[i]?.trim() ? `${field.label}: ${values[i]!.trim()}` : ''))
            .filter(Boolean)
            .join('\n'),
          formReply: true,
        })
      }}
    >
      {fields.map((field, i) => (
        <div key={i} className="yl-vis__field" style={lag(i, 40)}>
          <span className="yl-vis__label" id={`${id}-${i}`}>
            {field.label}
          </span>
          {field.options.length ? (
            <span className="yl-vis__seg" role="radiogroup" aria-labelledby={`${id}-${i}`}>
              {field.options.map((option, j) => (
                <button
                  key={j}
                  type="button"
                  role="radio"
                  aria-checked={values[i] === option}
                  className="yl-vis__opt"
                  disabled={closed}
                  onClick={() => set(i, values[i] === option ? '' : option)}
                >
                  {option}
                </button>
              ))}
            </span>
          ) : (
            <input
              className="yl-vis__input"
              aria-labelledby={`${id}-${i}`}
              placeholder={field.hint}
              value={values[i] ?? ''}
              disabled={closed}
              maxLength={400}
              onChange={(e) => set(i, e.currentTarget.value)}
            />
          )}
        </div>
      ))}
      <div className="yl-vis__formfoot">
        {closed ? (
          <span className="yl-vis__sent">Sent</span>
        ) : (
          <button type="submit" className="yl-vis__send" disabled={!ready}>
            Send
          </button>
        )}
      </div>
    </form>
  )
}

export function Checklist({ spec }: Props) {
  const items = list<string | [string, boolean]>(spec['items'], 16)
  const [done, setDone] = useState(() =>
    items.map((item) => Array.isArray(item) && item[1] === true),
  )
  const count = done.filter(Boolean).length
  return (
    <div className="yl-vis__todo">
      <span className="yl-vis__tally">
        {count} of {items.length} done
      </span>
      <span className="yl-vis__track yl-vis__track--thin">
        <span
          className="yl-vis__fill"
          style={{ width: `${(count / (items.length || 1)) * 100}%` }}
        />
      </span>
      {items.map((item, i) => (
        <button
          key={i}
          type="button"
          className="yl-vis__todo-row yl-hov"
          role="checkbox"
          aria-checked={done[i]}
          style={lag(i, 35)}
          onClick={() => setDone((was) => was.map((one, j) => (j === i ? !one : one)))}
        >
          <span className="yl-vis__tick" aria-hidden>
            {done[i] && <CheckIcon size={11} />}
          </span>
          <span className="yl-vis__name">{words(Array.isArray(item) ? item[0] : item)}</span>
        </button>
      ))}
    </div>
  )
}

/** A cell that is a figure: an amount with an optional sign, currency and short unit. */
export const FIGURE = /^\s*[-+−~≈]?\s*[$€£¥]?\s*\d[\d.,\s]*\s*(?:[%a-zµ/]{1,5}\.?)?\s*$/i

export function Table({ spec }: Props) {
  const cols = list<string>(spec['cols'], 6).map(words)
  const rows = list<unknown[]>(spec['rows'], 30).filter(Array.isArray)
  const value = (x: unknown) => toNumber(x)
  const [sort, setSort] = useState<{ col: number; up: boolean } | null>(null)
  const sorted = sort
    ? [...rows].sort((a, b) => {
        const x = a[sort.col]
        const y = b[sort.col]
        const diff =
          value(x) !== null && value(y) !== null
            ? value(x)! - value(y)!
            : words(x).localeCompare(words(y))
        return sort.up ? diff : -diff
      })
    : rows
  // A column of figures ("4.2 s", "$40", 12%) is set right-aligned in tabular digits.
  const figures = cols.map((_, c) => {
    const cells = rows.map((row) => row[c]).filter((x) => words(x).trim() !== '')
    return cells.length > 0 && cells.every((x) => typeof x === 'number' || FIGURE.test(words(x)))
  })
  return (
    <>
      <div className="yl-vis__table">
        <table>
          <thead>
            <tr>
              {cols.map((col, i) => (
                <th
                  key={i}
                  data-num={figures[i] || undefined}
                  aria-sort={sort?.col === i ? (sort.up ? 'ascending' : 'descending') : undefined}
                >
                  <button
                    type="button"
                    className="yl-vis__sort"
                    data-sorted={sort?.col === i ? (sort.up ? 'up' : 'down') : undefined}
                    onClick={() =>
                      setSort(sort?.col === i ? { col: i, up: !sort.up } : { col: i, up: true })
                    }
                  >
                    {col}
                    <ChevronIcon size={10} className="yl-vis__chev" />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, r) => (
              <tr key={rows.indexOf(row)} style={sort ? undefined : lag(r, 30)}>
                {cols.map((_, c) => (
                  <td key={c} data-num={figures[c] || undefined}>
                    {typeof row[c] === 'number' ? number(row[c] as number) : words(row[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More items={spec['rows']} most={30} />
    </>
  )
}

const COLOR =
  /^(?:#(?:[0-9a-f]{3,4}){1,2}|(?:rgba?|hsla?|oklch|oklab)\([\d\s.,%/+-]*(?:deg)?[\d\s.,%/+-]*\))$/i

export function Palette({ spec }: Props) {
  return (
    <div className="yl-vis__palette">
      {list<[string, string]>(spec['items'], 12).map((item, i) => {
        if (!Array.isArray(item)) return null
        const value = words(item[1])
        return (
          <div key={i} className="yl-vis__chip" style={lag(i, 35)}>
            <span
              className="yl-vis__color"
              style={COLOR.test(value.trim()) ? { backgroundColor: value.trim() } : undefined}
            />
            <span className="yl-vis__says">
              <span className="yl-vis__head">{words(item[0])}</span>
              <code className="yl-vis__detail">{value}</code>
            </span>
            <Copy text={value} />
          </div>
        )
      })}
    </div>
  )
}

export function Delta({ spec }: Props) {
  const lower = words(spec['better']).toLowerCase() === 'lower'
  const higher = words(spec['better']).toLowerCase() === 'higher'
  const items = list<unknown[]>(spec['items'], 12).flatMap(
    (one): [string, number, number, string][] => {
      if (!Array.isArray(one)) return []
      const a = toNumber(one[1])
      const b = toNumber(one[2])
      // A unit per row ([label, before, after, "ms"]) wins over the visual's own.
      const unit = typeof one[3] === 'string' ? one[3] : (spec.unit ?? '')
      return a === null || b === null ? [] : [[words(one[0]), a, b, unit]]
    },
  )
  const better = lower ? 'lower' : higher ? 'higher' : ''
  return (
    <>
      <div className="yl-vis__deltas">
        {items.map(([label, a, b, unit], i) => {
          const change = a ? ((b - a) / Math.abs(a)) * 100 : 0
          const way = b > a ? 'up' : b < a ? 'down' : ''
          const top = Math.max(Math.abs(a), Math.abs(b)) || 1
          return (
            <div key={i} className="yl-vis__dlt" style={lag(i, 45)}>
              <span className="yl-vis__label">{label}</span>
              <span className="yl-vis__was">{number(a, unit)}</span>
              <span className="yl-vis__to" aria-label="to">
                <svg viewBox="0 0 12 10" aria-hidden>
                  <path d="M1 5h9M6.5 1.5 10 5 6.5 8.5" />
                </svg>
              </span>
              <span className="yl-vis__value">{number(b, unit)}</span>
              {a && Math.round(change) ? (
                <Change way={way} better={better}>
                  {number(Math.abs(Math.round(change)))}%
                </Change>
              ) : (
                <span className="yl-vis__change">{b === a ? 'same' : ''}</span>
              )}
              <span className="yl-vis__pair" aria-hidden>
                <span style={{ width: `${(Math.abs(a) / top) * 100}%` }} />
                <span style={{ width: `${(Math.abs(b) / top) * 100}%` }} />
              </span>
            </div>
          )
        })}
      </div>
      <More items={spec['items']} most={12} />
    </>
  )
}

export const MORE = {
  delta: Delta,
  form: Form,
  columns: Columns,
  lines: Lines,
  donut: Donut,
  gauge: Gauge,
  progress: Progress,
  range: Range,
  funnel: Funnel,
  scores: Scores,
  facts: Facts,
  keys: Keys,
  commands: Commands,
  files: Files,
  diff: Diff,
  callout: Callout,
  tags: Tags,
  flow: Flow,
  sequence: Sequence,
  layers: Layers,
  matrix: Matrix,
  board: Board,
  calendar: Calendar,
  tabs: Tabs,
  faq: Faq,
  choices: Choices,
  checklist: Checklist,
  table: Table,
  palette: Palette,
}
