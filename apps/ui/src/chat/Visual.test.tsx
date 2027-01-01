// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatMarkdown } from './copy-markdown'
import { Markdown } from './Markdown'
import { Visual } from './Visual'
import { MORE } from './VisualKinds'
import { VisualAnswer, type VisualReply } from './visualKit'
import {
  CORE,
  MORE_KINDS,
  TILE_KINDS,
  parseVisual,
  visualMarkdown,
  visualsAsMarkdown,
} from './visualSpec'

vi.mock('./store', () => ({ openLink: () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('IntersectionObserver', undefined)
})

beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const draw = (node: React.ReactNode) => act(async () => root.render(node))
const fence = (spec: unknown) =>
  '```visual\n' + (typeof spec === 'string' ? spec : JSON.stringify(spec)) + '\n```'

const L80 = 'A label that is far too long for one line of a chart and keeps on going past eighty'
const HARD: Record<string, unknown> = {
  bars: { items: [[L80, 1e12], ['zero', 0], ['neg', -5], ['text', '12'], ['none']] },
  stats: { items: [[L80, 123456789, { a: 1 }], ['null', null], 'bare', [1, 2, 3]] },
  steps: { items: [[L80, { a: 1 }], 42, null, ['only']] },
  compare: { cols: ['A', 'B'], rows: [[L80, true, { a: 1 }], 'bad', null, { label: 'x', A: 1 }] },
  tree: { items: [L80, '  a/', ['    b.ts', { a: 1 }], 42, null] },
  ring: {
    items: [
      [L80, 140],
      ['neg', -20],
      ['text', '50'],
    ],
  },
  line: {
    items: [
      ['a', 0],
      ['b', 5],
      ['c', 'x'],
      ['d', -1e9],
    ],
  },
  timeline: { items: ['bare', [L80, L80, { a: 1 }], null] },
  mix: {
    items: [
      { type: 'stats', items: [[L80, 1]], title: { a: 1 } },
      'bare',
      { type: 'sankey' },
      null,
    ],
    do: [L80, 'Go', { a: 1 }],
  },
  headline: { head: L80, text: { a: 1 } },
  countdown: { until: '2027-01-03T00:00', from: 'x', label: { a: 1 } },
  checks: { items: [[L80, 'PASSED', { a: 1 }], ['x', 3], 'bare'] },
  share: {
    items: [
      [L80, 50],
      ['zero', 0],
      ['neg', -1],
    ],
  },
  heat: { cols: 'abc', items: [-1, 0, 'x', null, 1e9, 3] },
  columns: {
    items: [
      [L80, -5],
      ['zero', 0],
      ['huge', 98765432],
    ],
  },
  lines: { cols: ['a'], series: [[L80, [1, null, 'x', -3]], 'bad', ['one', [1]]] },
  donut: {
    label: { a: 1 },
    items: [
      [L80, 1e12],
      ['zero', 0],
      ['neg', -3],
    ],
  },
  gauge: { value: -50, max: 0, label: { a: 1 } },
  progress: { items: [[L80, 5, 0], ['over', 300, 100], 'bare'] },
  range: {
    items: [
      [L80, 5, 1],
      ['bad', 'a', 2],
    ],
  },
  funnel: {
    items: [
      ['zero first', 0],
      [L80, 50],
      ['grows', 900],
    ],
  },
  scores: { max: 1000, items: [[L80, 2000, { a: 1 }], 'bare'] },
  facts: { items: [[L80, { a: 1 }], 'bare'] },
  keys: { items: [[L80, { a: 1 }], [42, 'n'], 'bare'] },
  commands: { items: [[L80, { a: 1 }], 42, null] },
  files: { items: [[L80, 123456, 98765], ['x.ts'], 'bare.ts', ['n.ts', -3, -4]] },
  diff: { items: [`+${L80}`, 42, null] },
  callout: { tone: 'shout', head: { a: 1 }, text: L80 },
  tags: { items: [L80, [L80, 1e9], 42, null] },
  flow: { items: [[L80, { a: 1 }], 42, null] },
  sequence: { actors: [L80, 'B'], items: [['nobody', 'B', 'x'], ['B', 'B', { a: 1 }], 'bad'] },
  layers: { items: [[L80, { a: 1 }], 42, null] },
  matrix: { axes: [L80], items: [[L80, 50, -50], ['s', 'a', 'b'], 'bad'] },
  board: { items: [[L80, [L80, 42, null, { a: 1 }]], ['bad', 'x'], 'bad'] },
  calendar: {
    month: 'not a month',
    items: [
      [0, 'zero'],
      [40, 'out'],
      ['x', { a: 1 }],
    ],
  },
  tabs: { items: [[L80, { a: 1 }], ['array', ['one', 2]], 'bad'] },
  faq: { items: [[L80, { a: 1 }], 'bad'] },
  choices: { items: [[L80, { a: 1 }], 42, null] },
  form: { items: [[L80, { a: 1 }], [L80, [L80, { a: 1 }, null]], 42, null, ['only']] },
  checklist: { items: [[L80, 'yes'], 42, null] },
  table: { cols: [L80, 'B'], rows: [[L80, { a: 1 }], 'bad', { [L80]: 1, B: 2 }] },
  delta: {
    better: 'lower',
    items: [[L80, 0, 5], ['same', 3, 3], ['text', '2,400', '1100'], 'bad'],
  },
  palette: {
    items: [[L80, 'not a colour'], ['x', 'rgb(0 0 0) url(https://x.invalid/a.png)'], 'bad'],
  },
}

describe('parseVisual', () => {
  it('knows every kind the renderer draws, and only those', () => {
    expect(new Set(Object.keys(MORE))).toEqual(new Set(MORE_KINDS))
    for (const kind of [...CORE, ...MORE_KINDS, ...TILE_KINDS])
      expect(HARD[kind], kind).toBeDefined()
  })

  it('never takes a prototype name for a kind', () => {
    for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty'])
      expect(parseVisual(JSON.stringify({ type, items: [['a', 1]] }))).toBeNull()
  })

  it('refuses what cannot draw: broken JSON, no kind, nothing to show', () => {
    for (const source of [
      '',
      '{"type":"bars","items":[["a",1],',
      '[1,2]',
      '"bars"',
      '{"type":"sankey","items":[["a",1]]}',
      '{"type":"bars","items":[]}',
      '{"type":"bars","items":[["a","x"]]}',
      '{"type":"steps","items":"one, two"}',
    ])
      expect(parseVisual(source), source).toBeNull()
  })

  it('takes fields agents get slightly wrong', () => {
    expect(parseVisual('{"type":"Bar","data":[{"label":"a","value":"3"}]}')).toMatchObject({
      type: 'bars',
      items: [['a', '3']],
    })
    expect(parseVisual('{"type":"check","items":[{"name":"lint","status":"pass"}]}')).toMatchObject(
      { type: 'checks', items: [['lint', 'pass']] },
    )
    expect(
      parseVisual('{"type":"table","columns":["A","B"],"rows":[{"A":1,"B":2}]}'),
    ).toMatchObject({ cols: ['A', 'B'], rows: [[1, 2]] })
    expect(parseVisual('{"type":"bars","title":{"a":1},"items":[["a",1]]}')?.title).toBe('1')
  })
})

describe('Visual', () => {
  it('draws every kind from its hardest input without throwing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [type, rest] of Object.entries(HARD)) {
      await draw(
        <Markdown text={fence({ type, title: { a: 1 }, note: ['x'], ...(rest as object) })} />,
      )
      expect(page.querySelector('figure.yl-vis'), type).not.toBeNull()
      expect(page.textContent, type).not.toContain('[object Object]')
    }
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('shows one quiet line for what cannot be drawn, with the source a click away', async () => {
    await draw(<Markdown text={fence('{"type":"sankey","items":[["a",1]]}')} />)
    expect(page.querySelector('.yl-vis')).toBeNull()
    expect(page.textContent).toContain('This visual could not be drawn.')
    expect(page.textContent).not.toContain('sankey')
    const show = page.querySelector<HTMLButtonElement>('.yl-vis-broken__show')!
    await act(async () => show.click())
    expect(page.textContent).toContain('sankey')
  })

  it('keeps one card from the first ghost to the drawing, and plays its entrance only then', async () => {
    const spec = JSON.stringify({
      type: 'bars',
      title: 'Sizes',
      items: [
        ['a', 1],
        ['b', 2],
      ],
    })
    await draw(<Visual source={spec.slice(0, 30)} open />)
    const card = page.querySelector('figure.yl-vis')
    expect(card?.hasAttribute('data-drawing')).toBe(true)
    expect(page.textContent).toContain('Sizes')
    await draw(<Visual source={spec} open={false} />)
    expect(page.querySelector('figure.yl-vis')).toBe(card)
    expect(card?.hasAttribute('data-still')).toBe(false)
    expect(card?.hasAttribute('data-drawing')).toBe(false)
  })

  it('draws a chart once, whole: every bar and value label at the first paint, fading as one', async () => {
    const spec = JSON.stringify({
      type: 'columns',
      title: 'Correct digits',
      items: [
        ['x0', 3],
        ['x1', 12],
        ['x2', 29],
        ['x3', 59],
        ['x4', 118],
      ],
    })
    await draw(<Visual source={spec.slice(0, 40)} open />)
    await draw(<Visual source={spec} open />)
    const card = page.querySelector('figure.yl-vis')
    expect(card?.hasAttribute('data-whole')).toBe(true)
    expect(card?.hasAttribute('data-still')).toBe(false)
    expect(page.querySelectorAll('.yl-vis__colbar')).toHaveLength(5)
    expect([...page.querySelectorAll('.yl-vis__colvalue')].map((t) => t.textContent)).toEqual([
      '3',
      '12',
      '29',
      '59',
      '118',
    ])
    // Lists that are not pictures keep their row-by-row entrance.
    await draw(<Visual source={JSON.stringify({ type: 'steps', items: ['a', 'b'] })} open />)
    expect(page.querySelector('figure.yl-vis')?.hasAttribute('data-whole')).toBe(false)
  })

  it('draws a visual from history still: no entrance again', async () => {
    await draw(<Visual source={JSON.stringify({ type: 'bars', items: [['a', 1]] })} open={false} />)
    expect(page.querySelector('figure.yl-vis')?.hasAttribute('data-still')).toBe(true)
  })

  it('says how many rows it left out', async () => {
    const items = Array.from({ length: 40 }, (_, i) => [`r${i}`, i])
    await draw(<Visual source={JSON.stringify({ type: 'bars', items })} open={false} />)
    expect(page.querySelectorAll('.yl-vis__bar')).toHaveLength(16)
    expect(page.textContent).toContain('24 more not shown')
  })

  it('gives a chart its words for a screen reader', async () => {
    await draw(
      <Visual
        source={JSON.stringify({ type: 'bars', unit: 'ms', items: [['start', 1200]] })}
        open={false}
      />,
    )
    expect(page.querySelector('.yl-vis__body')?.getAttribute('aria-hidden')).toBe('true')
    expect(page.querySelector('.yl-sr')?.textContent).toMatch(/start: 1\D?200ms/)
  })

  it('draws no colour from a value that is more than a colour', async () => {
    await draw(<Markdown text={fence({ type: 'palette', ...(HARD['palette'] as object) })} />)
    for (const chip of page.querySelectorAll<HTMLElement>('.yl-vis__color'))
      expect(chip.getAttribute('style') ?? '').not.toContain('url(')
  })
})

describe('numbers', () => {
  it('keeps a unit apart from a shortened number', async () => {
    const { number } = await import('./visualKit')
    expect(number(1_234_567, 'ms')).toMatch(/^1[.,]2\D* ms$/)
    expect(number(420, 'ms')).toBe('420ms')
    expect(number(81, '%')).toBe('81%')
  })
})

describe('new kinds', () => {
  it('draws a before and after with its change, the better way in ink', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'delta',
          unit: 'ms',
          better: 'lower',
          items: [
            ['Start', 2400, 1100],
            ['Paint', 100, 150],
          ],
        })}
        open={false}
      />,
    )
    const [start, paint] = page.querySelectorAll('.yl-vis__dlt .yl-vis__change')
    expect(start?.textContent).toBe('down 54%')
    expect(start?.hasAttribute('data-good')).toBe(true)
    expect(paint?.textContent).toBe('up 50%')
    expect(paint?.hasAttribute('data-bad')).toBe(true)
  })

  it('takes a unit per row of a before and after', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'delta',
          items: [
            ['Cold start', 950, 420, 'ms'],
            ['Memory', 480, 352, 'MB'],
          ],
        })}
        open={false}
      />,
    )
    const values = [...page.querySelectorAll('.yl-vis__dlt .yl-vis__value')].map(
      (v) => v.textContent,
    )
    expect(values).toEqual(['420ms', '352MB'])
  })

  it('colours a stat change only when the visual says which way is better', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'stats',
          items: [
            ['Latency', '182 ms', '-9%', [], 'lower'],
            ['Errors', 4, '+2'],
          ],
        })}
        open={false}
      />,
    )
    const [latency, errors] = page.querySelectorAll('.yl-vis__stat .yl-vis__change')
    expect(latency?.hasAttribute('data-good')).toBe(true)
    expect(errors?.hasAttribute('data-good') || errors?.hasAttribute('data-bad')).toBe(false)
    expect(errors?.getAttribute('data-way')).toBe('up')
  })

  it('draws a line on a value axis of round numbers', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'line',
          unit: 'MB',
          items: [
            ['0', 212],
            ['10', 251],
            ['20', 259],
            ['30', 268],
          ],
        })}
        open={false}
      />,
    )
    const ticks = [...page.querySelectorAll('.yl-vis__grid text')].map((t) => t.textContent)
    expect(ticks.length).toBeGreaterThanOrEqual(3)
    expect(ticks.every((t) => /^\d+MB$/.test(t ?? ''))).toBe(true)
    expect(page.querySelector('.yl-vis__stroke')?.getAttribute('d')).toMatch(/^M[\d.]+,[\d.]+ C/)
  })

  it('sets a table column of figures right-aligned', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'table',
          cols: ['Test', 'Time'],
          rows: [
            ['renders', '4.2 s'],
            ['syncs', '3.1 s'],
          ],
        })}
        open={false}
      />,
    )
    const heads = [...page.querySelectorAll('.yl-vis__table thead th')]
    expect(heads.map((th) => th.hasAttribute('data-num'))).toEqual([false, true])
  })

  it('marks steps by their state when an agent gives one', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'steps',
          items: [
            ['Build', '', 'done'],
            ['Test', '', 'now'],
            ['Ship', '', 'next'],
          ],
        })}
        open={false}
      />,
    )
    const states = [...page.querySelectorAll('.yl-vis__step')].map((li) =>
      li.getAttribute('data-state'),
    )
    expect(states).toEqual(['done', 'now', 'next'])
    expect(page.querySelector('.yl-vis__steps')?.hasAttribute('data-states')).toBe(true)
  })

  it('draws a small trend under a stat', async () => {
    await draw(
      <Visual
        source={JSON.stringify({
          type: 'stats',
          items: [
            ['Tests', 1204, '+12', [1100, 1150, 1204]],
            ['Flat', 3],
          ],
        })}
        open={false}
      />,
    )
    expect(page.querySelectorAll('.yl-vis__spark')).toHaveLength(1)
  })
})

describe('choices', () => {
  const choices = JSON.stringify({ type: 'choices', items: ['Fix it', 'Leave it'] })
  it('sends one answer, shows it, and cannot be pressed again', async () => {
    const sent: VisualReply[] = []
    page.addEventListener('yl-visual-reply', (e) =>
      sent.push((e as CustomEvent<VisualReply>).detail),
    )
    await draw(<Visual source={choices} open={false} />)
    const [first, second] = page.querySelectorAll<HTMLButtonElement>('.yl-vis__choice')
    await act(async () => first!.click())
    await act(async () => second!.click())
    expect(sent).toEqual([{ text: 'Fix it' }])
    expect(first!.disabled && second!.disabled).toBe(true)
    expect(first!.hasAttribute('data-on')).toBe(true)
  })

  it('does not mark the wrong duplicate after another device answered', async () => {
    const source = JSON.stringify({
      type: 'choices',
      items: [
        ['Bay', 'North'],
        ['Bay', 'South'],
      ],
    })
    await draw(
      <VisualAnswer value="Bay">
        <Visual source={source} open={false} />
      </VisualAnswer>,
    )
    expect(page.querySelectorAll('.yl-vis__choice:disabled')).toHaveLength(2)
    expect(page.querySelector('.yl-vis__choice[data-on]')).toBeNull()
  })

  it('is closed once you said something after it, and marks what you chose', async () => {
    await draw(
      <VisualAnswer value="Leave it">
        <Visual source={choices} open={false} />
      </VisualAnswer>,
    )
    const buttons = [...page.querySelectorAll<HTMLButtonElement>('.yl-vis__choice')]
    expect(buttons.every((b) => b.disabled)).toBe(true)
    expect(buttons[1]!.hasAttribute('data-on')).toBe(true)
  })
})

describe('Copy as Markdown', () => {
  it('turns a visual into a table or a list, not JSON', () => {
    const text = `Here.\n\n${fence({ type: 'compare', title: 'Options', cols: ['A', 'B'], rows: [['Fast', true, false]] })}\n\n${fence({ type: 'bars', unit: 'KB', items: [['main', 412]] })}\n\nDone.`
    const out = visualsAsMarkdown(text)
    expect(out).not.toContain('```visual')
    expect(out).toContain('|  | A | B |')
    expect(out).toContain('| Fast | yes | no |')
    expect(out).toContain('- main: 412KB')
    const md = chatMarkdown({ title: 'T', cwd: '' }, [{ kind: 'text', id: 't', text } as never])
    expect(md).toContain('**Options**')
    expect(md).not.toContain('"type"')
  })

  it('leaves a fence that does not draw as it was', () => {
    const text = fence('{"type":"sankey"}')
    expect(visualsAsMarkdown(text)).toBe(text)
  })

  it('writes every kind as words', () => {
    for (const [type, rest] of Object.entries(HARD)) {
      const spec = parseVisual(JSON.stringify({ type, ...(rest as object) }))
      if (!spec) continue
      const out = visualMarkdown(spec)
      expect(out, type).not.toContain('[object Object]')
      expect(out.trim().length, type).toBeGreaterThan(0)
    }
  })
})

describe('form', () => {
  const form = JSON.stringify({
    type: 'form',
    title: 'Before I start',
    items: [
      ['Project name', 'e.g. atlas'],
      ['Database', ['Postgres', 'SQLite']],
    ],
  })
  it('sends the answers as one reply and closes', async () => {
    const sent: VisualReply[] = []
    page.addEventListener('yl-visual-reply', (e) =>
      sent.push((e as CustomEvent<VisualReply>).detail),
    )
    await draw(<Visual source={form} open={false} />)
    const input = page.querySelector<HTMLInputElement>('.yl-vis__input')!
    const send = page.querySelector<HTMLButtonElement>('.yl-vis__send')!
    expect(send.disabled).toBe(true)
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'atlas')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const [, sqlite] = page.querySelectorAll<HTMLButtonElement>('.yl-vis__opt')
    await act(async () => sqlite!.click())
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-vis__send')!.click())
    // The labels are the agent's words, and are sent as such.
    expect(sent).toEqual([{ text: 'Project name: atlas\nDatabase: SQLite', formReply: true }])
    expect(page.querySelector('.yl-vis__send')).toBeNull()
    expect(page.querySelector<HTMLInputElement>('.yl-vis__input')!.disabled).toBe(true)
  })

  it('is closed once you said something after it', async () => {
    await draw(
      <VisualAnswer value="anything">
        <Visual source={form} open={false} />
      </VisualAnswer>,
    )
    expect(page.querySelector('.yl-vis__send')).toBeNull()
    expect(
      [...page.querySelectorAll<HTMLButtonElement>('.yl-vis__opt')].every((b) => b.disabled),
    ).toBe(true)
  })
})
describe('line headline', () => {
  const line = (extra: object) =>
    JSON.stringify({
      type: 'line',
      items: [
        ['1', 1],
        ['2', 1.4],
        ['3', 1.55],
      ],
      ...extra,
    })
  it('shows no latest value or change when the visual does not say which way is better', async () => {
    await draw(<Visual source={line({})} open={false} />)
    expect(page.querySelector('.yl-vis__line-head')).toBeNull()
  })

  it('shows the latest value and its change when it does', async () => {
    await draw(<Visual source={line({ better: 'higher' })} open={false} />)
    expect(
      page.querySelector('.yl-vis__line-head .yl-vis__change')?.hasAttribute('data-good'),
    ).toBe(true)
  })
})

describe('ghost', () => {
  it('keeps a chart its height while it arrives', async () => {
    await draw(<Visual source={'{"type":"line","title":"Memory","items":[["a",1],'} open />)
    expect((page.querySelector('.yl-vis__card') as HTMLElement).style.minHeight).toBe('244px')
  })

  it('keeps room for a line headline that will be drawn above the plot', async () => {
    await draw(
      <Visual
        source={'{"type":"line","title":"Cold start","better":"lower","items":[["a",1],'}
        open
      />,
    )
    expect((page.querySelector('.yl-vis__card') as HTMLElement).style.minHeight).toBe('288px')
  })
})
