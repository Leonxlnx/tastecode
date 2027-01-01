// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Folds, Steps, Turn, Work, type Tool } from './items'
import { summary } from './work-summary'
import { CHUNK, FEW, LongRows, chunksOf } from './LongRows'
import type { ChatItem } from '@yolren/contracts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A running step's icon draws in a worker, which happy-dom has none of.
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

/** The page's own: what is near the view is told by the tests. */
class Observer {
  static all = new Set<Observer>()
  seen = new Set<Element>()
  constructor(readonly tell: (entries: object[]) => void) {
    Observer.all.add(this)
  }
  observe(el: Element) {
    this.seen.add(el)
  }
  unobserve(el: Element) {
    this.seen.delete(el)
  }
  disconnect() {
    Observer.all.delete(this)
  }
}
const real = globalThis.IntersectionObserver
let host: HTMLElement
let root: Root
beforeEach(() => {
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  globalThis.IntersectionObserver = real
})

const chunk = (at: number) => host.querySelector<HTMLElement>(`[data-chunk="${at}"]`)!
/** The chunk comes near the view, or leaves it as tall as `height`. */
const near = (at: number, isIntersecting: boolean, height = 500) =>
  act(() => {
    const target = chunk(at)
    for (const one of Observer.all)
      if (one.seen.has(target))
        one.tell([{ target, isIntersecting, boundingClientRect: { height } }])
  })

/** The chat's column, which keeps what is open. */
function Column({ children, searching }: { children: React.ReactNode; searching?: boolean }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const set = (id: string, open: boolean) =>
    setOpened((was) => {
      const next = new Set(was)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  return <Folds value={{ opened, set, searching: searching === true }}>{children}</Folds>
}

/** Enough of the page's frames for all that comes, or goes, with them. */
const frames = () => {
  for (let n = 0; n < 100; n++) act(() => vi.advanceTimersToNextFrame())
}

const step = (n: number, more: Partial<Tool> = {}): Tool => ({
  id: `s${n}`,
  kind: 'tool',
  tool: 'edit',
  name: 'edit',
  title: 'Edit',
  detail: `file-${n}.ts`,
  state: 'done',
  output: 'x',
  ...more,
})
const steps = (count: number) => Array.from({ length: count }, (_, n) => step(n))
const drawn = () => host.querySelectorAll('.yl-tl').length

describe('the rows of a long list', () => {
  it('are all there when they are few', () => {
    act(() => root.render(<LongRows count={FEW}>{(at) => <p key={at}>{at}</p>}</LongRows>))
    expect(host.querySelectorAll('p')).toHaveLength(FEW)
    expect(host.querySelector('.yl-long')).toBeNull()
  })

  it('come and go with the view, their space as tall as they were', () => {
    act(() =>
      root.render(
        <Column>
          <LongRows count={3000}>{(at) => <p key={at}>{at}</p>}</LongRows>
        </Column>,
      ),
    )
    // The first and the last (a run that grows shows its newest rows), the others a space.
    expect(host.querySelectorAll('p')).toHaveLength(2 * CHUNK)
    expect(chunk(5).style.height).toBe(`${CHUNK * 29}px`)
    near(5, true)
    expect(chunk(5).textContent).toContain(String(5 * CHUNK))
    expect(chunk(5).style.height).toBe('')
    near(5, false, 1234)
    expect(chunk(5).childElementCount).toBe(0)
    expect(chunk(5).style.height).toBe('1234px')
    // Folded or in a tab out of sight they have no height: they did not leave.
    near(0, false, 0)
    expect(chunk(0).childElementCount).toBe(CHUNK)
  })

  it('stay once they are there where nothing keeps what is open in them', () => {
    act(() => root.render(<LongRows count={3000}>{(at) => <p key={at}>{at}</p>}</LongRows>))
    near(5, true)
    near(5, false)
    expect(chunk(5).childElementCount).toBe(CHUNK)
  })

  it('that come in above the view taller than their space leave what you read in place', () => {
    host.style.overflowY = 'auto'
    host.scrollTop = 5000
    const box = (top: number, height: number) => () =>
      ({ top, height, bottom: top + height }) as DOMRect
    host.getBoundingClientRect = box(0, 800)
    act(() =>
      root.render(
        <Column>
          <LongRows count={3000}>{(at) => <p key={at}>{at}</p>}</LongRows>
        </Column>,
      ),
    )
    near(0, false)
    chunk(2).getBoundingClientRect = box(-1500, CHUNK * 29 + 100)
    near(2, true)
    expect(host.scrollTop).toBe(5100)
    near(2, false)
    // One that reaches into the view grows downwards.
    chunk(3).getBoundingClientRect = box(-200, CHUNK * 29 + 100)
    near(3, true)
    expect(host.scrollTop).toBe(5100)
  })

  it('are all there for Find, some with each frame, and go again after it', () => {
    vi.useFakeTimers()
    const show = (searching: boolean) =>
      act(() =>
        root.render(
          <Column searching={searching}>
            <LongRows count={3000}>{(at) => <p key={at}>{at}</p>}</LongRows>
          </Column>,
        ),
      )
    const rows = () => host.querySelectorAll('p').length
    try {
      show(false)
      show(true)
      act(() => vi.advanceTimersToNextFrame())
      expect(rows()).toBeGreaterThan(2 * CHUNK)
      expect(rows()).toBeLessThan(10 * CHUNK)
      frames()
      expect(rows()).toBe(3000)
      // Out of sight they are as tall as their space, and not drawn.
      expect(chunk(7).style.contentVisibility).toBe('auto')
      near(7, true)
      expect(chunk(7).style.contentVisibility).toBe('')
      near(7, false, 700)
      expect(chunk(7).style.containIntrinsicHeight).toBe('700px')
      show(false)
      act(() => vi.advanceTimersToNextFrame())
      expect(rows()).toBeGreaterThan(2000)
      frames()
      expect(rows()).toBe(2 * CHUNK)
      expect(chunk(7).style.height).toBe('700px')
    } finally {
      vi.useRealTimers()
    }
  })

  it('are drawn once for Find, not again with each that comes in after them', () => {
    vi.useFakeTimers()
    const drew: number[] = []
    const Row = ({ at }: { at: number }) => {
      drew.push(at)
      return <p>{at}</p>
    }
    const row = (at: number) => <Row key={at} at={at} />
    try {
      act(() =>
        root.render(
          <Column searching>
            <LongRows count={3000}>{row}</LongRows>
          </Column>,
        ),
      )
      frames()
      expect(host.querySelectorAll('p')).toHaveLength(3000)
      expect(drew).toHaveLength(3000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('are put together by what they weigh, never split', () => {
    const chunks = chunksOf(5, (at) => [15, 10, 5, 900, 1][at]!)
    expect(chunks.map(({ from, to }) => [from, to])).toEqual([
      [0, 1],
      [1, 3],
      [3, 4],
      [4, 5],
    ])
  })
})

describe('a turn with thousands of steps', () => {
  it('has only its newest folded steps made until its line is opened', () => {
    act(() =>
      root.render(
        <Column>
          <Steps chat="c" items={steps(3000)} live={false} />
        </Column>,
      ),
    )
    expect(host.querySelector('.yl-steps__sum')!.textContent).toBe('Edited 3,000 files')
    expect(drawn()).toBeLessThan(10)
    act(() => host.querySelector<HTMLElement>('.yl-steps__sum')!.click())
    expect(drawn()).toBe(2 * CHUNK)
    // A step opened, scrolled away from and back to is open still.
    act(() => host.querySelector<HTMLElement>('.yl-tl .yl-tl__row')!.click())
    near(0, false)
    expect(drawn()).toBe(CHUNK)
    near(0, true)
    expect(host.querySelector('.yl-tl .yl-tl__row')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('holds nothing in its rows that a :has() rule looks for', () => {
    // The browser works out the styles of the whole page again for each such part that comes in.
    const dir = path.join(import.meta.dirname, '../styles')
    const css = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.css'))
      .map((file) => readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[^]*?\*\//g, ''))
      .join('\n')
    // One with no name before it is asked of every element there is.
    expect(css.match(/[^\n]*(?:^|[\s>+~,])(?<!:is\([^()\n]*):has\([^\n]*/gm) ?? []).toEqual([])
    const looked = new Set(
      [...css.matchAll(/:has\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)].flatMap(
        ([, inside]) => inside!.match(/(?<=\.)[\w-]+/g) ?? [],
      ),
    )
    expect(looked.size).toBeGreaterThan(10)
    act(() =>
      root.render(
        <Column>
          <Steps chat="c" items={steps(2)} live={false} />
        </Column>,
      ),
    )
    act(() => host.querySelector<HTMLElement>('.yl-tl__row')!.click())
    const own = [...host.querySelectorAll('.yl-steps *')].flatMap((el) => [...el.classList])
    expect(own).toContain('yl-tl__chev')
    expect(own.filter((name) => looked.has(name))).toEqual([])
  })

  it('shows the step it is at while it runs', () => {
    const list = [...steps(500), step(500, { state: 'running' })]
    act(() => root.render(<Steps chat="c" items={list} live />))
    const open = [...host.querySelectorAll('.yl-acc[data-open] > .yl-acc__inner > .yl-tl')]
    expect(open).toHaveLength(1)
    expect(open[0]!.textContent).toContain('file-500.ts')
  })

  it('lists the first of the files it changed, and all of them when asked', () => {
    const turn = (count: number) =>
      ({
        id: 'turn1',
        kind: 'turn',
        state: 'done',
        ms: 1000,
        files: Array.from({ length: count }, (_, n) => ({
          path: `src/file-${n}.ts`,
          added: 1,
          removed: 0,
        })),
      }) as Extract<ChatItem, { kind: 'turn' }>
    const show = (count: number, last = true, past = false) =>
      act(() =>
        root.render(
          <Column key={`${count}${last}${past}`}>
            <Turn
              item={turn(count)}
              patches={new Map()}
              last={last}
              past={past}
              busy={false}
              pr={undefined}
              said=""
              onFork={null}
              onChanges={() => {}}
              onSay={() => {}}
            />
          </Column>,
        ),
      )
    const rows = () => host.querySelectorAll('.yl-files__row').length
    show(12)
    expect(rows()).toBe(12)
    expect(host.querySelector('.yl-more')).toBeNull()
    show(140)
    expect(host.querySelector('.yl-files__title')!.textContent).toBe('140 files changed')
    expect(rows()).toBe(10)
    const more = host.querySelector<HTMLElement>('.yl-files .yl-more')!
    expect(more.textContent).toBe('Show all 140 files')
    act(() => more.click())
    expect(host.querySelector('.yl-files .yl-more')).toBeNull()
    expect(host.querySelectorAll('.yl-files [data-chunk]')).toHaveLength(7)
    // Those of the newest one, too, once another turn has begun.
    show(12, true, true)
    expect(rows()).toBe(0)
    // An older turn's are one line that opens to them.
    show(12, false)
    expect(rows()).toBe(0)
    const head = host.querySelector<HTMLElement>('.yl-files__head')!
    expect(head.textContent).toContain('12 files changed')
    expect(head.getAttribute('aria-expanded')).toBe('false')
    act(() => head.click())
    expect(head.getAttribute('aria-expanded')).toBe('true')
    expect(rows()).toBe(12)
  })
})

describe("the line over a saved turn's answer", () => {
  const line = (over: Partial<Extract<ChatItem, { kind: 'turn' }>>, tools: Tool[] = steps(3)) => {
    const did = tools.length > 0 ? summary(tools) : undefined
    const end: Extract<ChatItem, { kind: 'turn' }> = {
      id: 't',
      kind: 'turn',
      state: 'stopped',
      ms: 0,
      files: [],
      ...over,
    }
    act(() =>
      root.render(
        <Work id="work:t" end={end} did={did} gather={false}>
          {tools.length > 0 && <p>steps</p>}
        </Work>,
      ),
    )
    return host.querySelector('.yl-work')?.textContent
  }

  it('says how it went: stopped, how long it worked, or what it did where no times were saved', () => {
    expect(line({ ms: 90_000, elsewhere: true })).toBe(
      'Stopped early after 1m 30s · Edited 3 files',
    )
    expect(line({ elsewhere: true })).toBe('Stopped · Edited 3 files')
    expect(line({ state: 'done', ms: 5000, elsewhere: true })).toBe(
      'Worked for 5s · Edited 3 files',
    )
    expect(line({ state: 'done', elsewhere: true })).toBe('Edited 3 files')
    expect(line({ state: 'done', elsewhere: true }, [])).toBeUndefined()
    // A turn made here has its times.
    expect(line({ state: 'done' }, [])).toBe('Worked for 1s')
  })
})
