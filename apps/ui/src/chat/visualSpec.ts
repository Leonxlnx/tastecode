import { lookup, number, pairs, toNumber, words } from './visualWords'

export type Spec = Record<string, unknown> & {
  type: string
  title?: string
  note?: string
  unit?: string
  /** The buttons under it, by what they say (VisualMix.tsx). */
  do?: string[]
}

export const CORE = [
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
] as const

export const MORE_KINDS = [
  'delta',
  'columns',
  'lines',
  'donut',
  'gauge',
  'progress',
  'range',
  'funnel',
  'scores',
  'facts',
  'keys',
  'commands',
  'files',
  'diff',
  'callout',
  'tags',
  'flow',
  'sequence',
  'layers',
  'matrix',
  'board',
  'calendar',
  'tabs',
  'faq',
  'choices',
  'form',
  'checklist',
  'table',
  'palette',
] as const

/** What puts others together or stands next to them (VisualMix.tsx). Apart from the two lists
    above, which the phone draws all of: there these are read as words. */
export const TILE_KINDS = ['mix', 'headline', 'countdown'] as const

/** The most tiles one mix has. */
export const MIX_MOST = 6
/** The most buttons under a visual, and how long what they say may be. */
const DO_MOST = 3
const DO_LONG = 60

const ALL = new Set<string>([...CORE, ...MORE_KINDS, ...TILE_KINDS])

const ALIASES: Record<string, string> = {
  bar: 'bars',
  pie: 'donut',
  kpi: 'stats',
  kpis: 'stats',
  status: 'checks',
  todo: 'checklist',
  sparkline: 'line',
  area: 'line',
  options: 'choices',
  change: 'delta',
  changes: 'delta',
  diffs: 'delta',
  before: 'delta',
  tiles: 'mix',
  bento: 'mix',
  hero: 'headline',
  timer: 'countdown',
}

const FIELDS: Record<string, string[][]> = {
  checks: [
    ['name', 'label', 'title'],
    ['status', 'state', 'result'],
    ['detail', 'note'],
  ],
  timeline: [
    ['time', 'when', 'date', 'at'],
    ['event', 'what', 'title', 'label'],
    ['detail', 'note'],
  ],
  stats: [
    ['label', 'name', 'title'],
    ['value', 'count'],
    ['change', 'delta', 'note'],
    ['trend', 'history', 'spark'],
    ['better'],
  ],
  files: [
    ['path', 'file', 'name'],
    ['added', 'adds', 'additions'],
    ['removed', 'dels', 'deletions'],
  ],
  range: [
    ['label', 'name'],
    ['from', 'min', 'low'],
    ['to', 'max', 'high'],
  ],
  progress: [
    ['label', 'name'],
    ['done', 'value'],
    ['total', 'max'],
  ],
  scores: [
    ['label', 'name'],
    ['score', 'value'],
    ['note', 'detail'],
  ],
  matrix: [['label', 'name'], ['x'], ['y']],
  delta: [
    ['label', 'name'],
    ['before', 'from', 'old', 'was'],
    ['after', 'to', 'new', 'now'],
    ['unit'],
  ],
  sequence: [['from'], ['to'], ['text', 'label', 'message']],
  palette: [
    ['name', 'label'],
    ['value', 'color', 'colour', 'hex'],
  ],
  facts: [
    ['key', 'label', 'name'],
    ['value', 'text'],
  ],
  keys: [
    ['keys', 'key', 'shortcut'],
    ['action', 'label', 'description'],
  ],
  checklist: [
    ['label', 'text', 'name', 'title'],
    ['done', 'checked'],
  ],
}
const TEXTS = [
  ['title', 'label', 'name', 'step', 'head', 'text'],
  ['detail', 'description', 'note'],
  ['state', 'status'],
]
const PAIRS = [
  ['label', 'name', 'key', 'x'],
  ['value', 'count', 'n', 'y'],
]
const TEXT_KINDS = new Set(['steps', 'flow', 'layers', 'choices', 'faq', 'tabs', 'commands'])

const pick = (from: Record<string, unknown>, keys: string[]) =>
  keys.find((key) => from[key] !== undefined) ?? ''

function asRow(item: unknown, type: string): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item
  const one = item as Record<string, unknown>
  const fields = FIELDS[type] ?? (TEXT_KINDS.has(type) ? TEXTS : PAIRS)
  const row = fields.map((keys) => one[pick(one, keys)])
  while (row.length > 1 && row[row.length - 1] === undefined) row.pop()
  return row
}

function tableRows(rows: unknown, cols: unknown[], lead: boolean): unknown[] {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row
    const one = row as Record<string, unknown>
    const cells = cols.map((col) => one[words(col)])
    return lead ? [one[pick(one, ['label', 'name', 'option', 'title'])], ...cells] : cells
  })
}

export function parseVisual(source: string): Spec | null {
  try {
    return specOf(JSON.parse(source))
  } catch {
    return null
  }
}

const buttons = (given: unknown) => {
  const said = (Array.isArray(given) ? given : [given]).map((one) => words(one).trim())
  return [...new Set(said)].filter((one) => one && one.length <= DO_LONG).slice(0, DO_MOST)
}

function specOf(raw: unknown, inMix = false): Spec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const spec = { ...(raw as Record<string, unknown>) }
  if (typeof spec['type'] !== 'string') return null
  let type = spec['type'].trim().toLowerCase()
  if (!ALL.has(type)) type = lookup(ALIASES, type) ?? (ALL.has(`${type}s`) ? `${type}s` : type)
  if (!ALL.has(type)) return null
  spec['type'] = type
  if (spec['title'] !== undefined) spec['title'] = words(spec['title'])
  if (spec['note'] !== undefined) spec['note'] = words(spec['note'])
  if (spec['unit'] !== undefined) spec['unit'] = words(spec['unit'])
  // A pick is one answer, so a visual that already asks has no buttons, nor has a tile of its own.
  const does = inMix || type === 'choices' || type === 'form' ? [] : buttons(spec['do'])
  if (does.length) spec['do'] = does
  else delete spec['do']
  if (type === 'headline') {
    spec['head'] = words(spec['head'] ?? spec['title'])
    delete spec['title']
    return spec['head'] ? (spec as Spec) : null
  }
  if (type === 'countdown') return Date.parse(words(spec['until'])) ? (spec as Spec) : null
  if (type === 'mix') {
    if (inMix) return null
    const tiles = (Array.isArray(spec['items']) ? spec['items'] : [])
      .map((one) => specOf(one, true))
      .filter((one) => one !== null)
    spec['items'] = tiles.slice(0, MIX_MOST)
    return tiles.length ? (spec as Spec) : null
  }
  if (spec['items'] === undefined)
    spec['items'] = spec['data'] ?? spec['values'] ?? spec['points'] ?? spec['lines']
  if (spec['cols'] === undefined) spec['cols'] = spec['columns'] ?? spec['headers']
  if (Array.isArray(spec['items'])) spec['items'] = spec['items'].map((item) => asRow(item, type))
  if (type === 'compare' || type === 'table') {
    if (!Array.isArray(spec['cols']) || !Array.isArray(spec['rows'])) return null
    const rows = tableRows(spec['rows'], spec['cols'], type === 'compare')
    spec['rows'] = rows
    return rows.length ? (spec as Spec) : null
  }
  if (type === 'lines') return Array.isArray(spec['series']) ? (spec as Spec) : null
  if (type === 'gauge') return toNumber(spec['value']) === null ? null : (spec as Spec)
  if (type === 'callout') return words(spec['text']) ? (spec as Spec) : null
  if (type === 'sequence' && !Array.isArray(spec['actors'])) return null
  if (!Array.isArray(spec['items']) || !spec['items'].length) return null
  if (['bars', 'line', 'ring', 'share', 'columns', 'donut', 'funnel'].includes(type))
    return pairs(spec['items']).length ? (spec as Spec) : null
  return spec as Spec
}

const STATE: Record<string, string> = {
  pass: 'passed',
  passed: 'passed',
  ok: 'passed',
  done: 'passed',
  fail: 'failed',
  failed: 'failed',
  error: 'failed',
  skip: 'skipped',
  skipped: 'skipped',
  pending: 'skipped',
  run: 'running',
  running: 'running',
}

const rowsOf = (items: unknown) => (Array.isArray(items) ? items : [])
const cells = (item: unknown): unknown[] => (Array.isArray(item) ? item : [item])
const joined = (...parts: unknown[]) =>
  parts
    .map(words)
    .filter((part) => part.trim())
    .join(', ')
const said = (head: unknown, rest: string) => (rest ? `${words(head)}: ${rest}` : words(head))
const shown = (value: unknown, unit?: string) => {
  const n = toNumber(value)
  return n === null ? words(value) : number(n, unit)
}

/** The visual as lines of plain words: what a screen reader hears and what Copy as Markdown keeps. */
export function visualLines(spec: Spec): string[] {
  const items = rowsOf(spec['items'])
  const unit = spec.unit
  switch (spec.type) {
    case 'mix':
      return (items as Spec[]).flatMap((one) =>
        visualLines(one).map((line) => (one.title ? `${one.title}, ${line}` : line)),
      )
    case 'headline':
      return [joined(spec['head'], spec['text'])]
    case 'countdown':
      return [said(spec['label'] ?? 'Until', words(spec['until']))]
    case 'bars':
    case 'line':
    case 'share':
    case 'columns':
    case 'donut':
    case 'funnel':
      return pairs(items).map(([label, n]) => `${label}: ${number(n, unit)}`)
    case 'ring':
      return pairs(items).map(([label, n]) => `${label}: ${Math.round(n)}%`)
    case 'stats':
      return items.map((item) => {
        const [label, value, change] = cells(item)
        return said(label, joined(shown(value), change))
      })
    case 'checks':
      return items.map((item) => {
        const [name, state, detail] = cells(item)
        return said(name, joined(lookup(STATE, state) ?? state, detail))
      })
    case 'timeline':
      return items.map((item) => {
        const [time, what, detail] = Array.isArray(item) ? item : ['', item]
        return said(time || what, joined(time ? what : '', detail))
      })
    case 'tree':
    case 'commands':
    case 'diff':
      return items.map((item) => joined(...cells(item)))
    case 'heat': {
      const values = items.map(toNumber).filter((n): n is number => n !== null)
      return [`${values.length} values, highest ${number(Math.max(...values, 0))}`]
    }
    case 'gauge':
      return [
        said(
          spec['label'] ?? spec.title ?? 'Value',
          `${shown(spec['value'], unit)}${spec['max'] !== undefined ? ` of ${shown(spec['max'], unit)}` : ''}`,
        ),
      ]
    case 'progress':
      return items.map((item) => {
        const [label, done, total] = cells(item)
        return said(
          label,
          total === undefined ? `${shown(done)}%` : `${shown(done)} of ${shown(total)}`,
        )
      })
    case 'delta':
      return items.map((item) => {
        const [label, a, b, own] = cells(item)
        const its = typeof own === 'string' ? own : unit
        return said(label, `from ${shown(a, its)} to ${shown(b, its)}`)
      })
    case 'range':
      return items.map((item) => {
        const [label, a, b] = cells(item)
        return said(label, `${shown(a)} to ${shown(b, unit)}`)
      })
    case 'scores':
      return items.map((item) => {
        const [label, score, note] = cells(item)
        return said(label, joined(`${shown(score)} of ${shown(spec['max'] ?? 10)}`, note))
      })
    case 'files':
      return items.map((item) => {
        const [path, adds, dels] = cells(item)
        return said(path, joined(adds ? `+${words(adds)}` : '', dels ? `−${words(dels)}` : ''))
      })
    case 'callout':
      return [said(spec['head'] ?? '', words(spec['text']))]
    case 'sequence':
      return items.map((item) => {
        const [from, to, text] = cells(item)
        return said(`${words(from)} to ${words(to)}`, words(text))
      })
    case 'matrix': {
      const [x, y] = rowsOf(spec['axes']).map(words)
      return items.map((item) => {
        const [label, a, b] = cells(item)
        return said(label, joined(`${x || 'x'} ${words(a)}`, `${y || 'y'} ${words(b)}`))
      })
    }
    case 'board':
      return items.map((item) => {
        const [name, cards] = cells(item)
        return said(name, joined(...rowsOf(cards)))
      })
    case 'calendar':
      return [
        said(
          spec['month'] ?? '',
          items
            .map((item) => (Array.isArray(item) ? said(item[0], words(item[1])) : words(item)))
            .join('; '),
        ),
      ]
    case 'lines': {
      const cols = rowsOf(spec['cols']).map(words)
      return rowsOf(spec['series']).map((one) => {
        const [name, values] = cells(one)
        return said(
          name,
          rowsOf(values)
            .map((v, i) => `${cols[i] ?? i + 1} ${shown(v, unit)}`)
            .join(', '),
        )
      })
    }
    case 'checklist':
      return items.map((item) => {
        const [label, done] = cells(item)
        return `${done === true ? 'done' : 'open'}: ${words(label)}`
      })
    default:
      return items.map((item) => {
        const [head, ...rest] = cells(item)
        return said(head, joined(...rest))
      })
  }
}

const cell = (value: unknown) =>
  (value === true ? 'yes' : value === false ? 'no' : shown(value)).replace(/\|/g, '\\|')

/** The visual as Markdown, for Copy as Markdown: a table for tables, else a list. */
export function visualMarkdown(spec: Spec): string {
  const out: string[] = []
  if (spec.title) out.push(`**${spec.title}**`)
  if (spec.type === 'mix')
    out.push(...rowsOf(spec['items']).map((one) => visualMarkdown(one as Spec)))
  else if (spec.type === 'headline')
    out.push(`**${words(spec['head'])}**`, ...(spec['text'] ? [words(spec['text'])] : []))
  else if (spec.type === 'compare' || spec.type === 'table') {
    const cols = rowsOf(spec['cols']).map(words)
    const head = spec.type === 'compare' ? ['', ...cols] : cols
    out.push(
      [
        `| ${head.map(cell).join(' | ')} |`,
        `| ${head.map(() => '---').join(' | ')} |`,
        ...rowsOf(spec['rows'])
          .filter(Array.isArray)
          .map((row) => `| ${head.map((_, i) => cell(row[i])).join(' | ')} |`),
      ].join('\n'),
    )
  } else if (spec.type === 'steps' || spec.type === 'flow' || spec.type === 'choices') {
    out.push(
      visualLines(spec)
        .map((line, i) => `${i + 1}. ${line}`)
        .join('\n'),
    )
  } else if (spec.type === 'checklist') {
    out.push(
      rowsOf(spec['items'])
        .map((item) => {
          const [label, done] = cells(item)
          return `- [${done === true ? 'x' : ' '}] ${words(label)}`
        })
        .join('\n'),
    )
  } else if (spec.type === 'tree' || spec.type === 'commands' || spec.type === 'diff') {
    const lang = spec.type === 'diff' ? 'diff' : ''
    out.push(['```' + lang, ...visualLines(spec), '```'].join('\n'))
  } else
    out.push(
      visualLines(spec)
        .map((line) => `- ${line}`)
        .join('\n'),
    )
  if (spec.note) out.push(`*${spec.note}*`)
  return out.join('\n\n')
}

const FENCED = /^([ \t]*)(`{3,}|~{3,})[ \t]*visual[ \t]*\n([\s\S]*?)\n[ \t]*\2[ \t]*$/gm

/** A reply's text with each ```visual fence that draws turned into Markdown. */
export function visualsAsMarkdown(text: string): string {
  if (!text.includes('visual')) return text
  return text.replace(FENCED, (whole, _indent, _fence, body: string) => {
    const spec = parseVisual(body)
    return spec ? visualMarkdown(spec) : whole
  })
}
