// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const view = vi.hoisted(() => ({ reading: false, glides: false }))
vi.mock('./follow', async (original) => ({
  ...(await original<typeof import('./follow')>()),
  readFrom: () => view.reading,
  gliding: () => view.glides,
}))

const { Earlier, leadToLine, useSight } = await import('./Earlier')
const { Folds } = await import('./folds')

let root: Root
let page: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  view.reading = view.glides = false
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(() => root.unmount())
  page.remove()
  vi.useRealTimers()
})
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))

describe('where the newest stretches of a running turn begin', () => {
  function Sight({ chat, sight, ready }: { chat: string; sight?: string; ready: boolean }) {
    const column = useRef<HTMLDivElement>(null)
    return <div ref={column}>{useSight(chat, sight, ready, column).sight ?? 'all'}</div>
  }
  const show = (chat: string, sight?: string, ready = true) =>
    act(() => root.render(<Sight chat={chat} sight={sight} ready={ready} />))

  it('is there at once in a chat that is opened, and waits while you read further up', async () => {
    await show('c1', undefined, false)
    expect(page.textContent).toBe('all')
    await show('c1', 'x1')
    expect(page.textContent).toBe('x1')
    view.reading = true
    await show('c1', 'x2')
    await pass(5000)
    expect(page.textContent).toBe('x1')
    view.reading = false
    await pass(300)
    expect(page.textContent).toBe('x2')
    await show('c2', 'x7')
    expect(page.textContent).toBe('x7')
  })

  it('waits for the view to rest, but not for long', async () => {
    await show('c1', 'x1')
    view.glides = true
    await show('c1', 'x2')
    await pass(200)
    expect(page.textContent).toBe('x1')
    await pass(400)
    expect(page.textContent).toBe('x2')
  })
})

describe('the earlier work of a running turn, under the working line', () => {
  const opened = new Set<string>()
  beforeEach(() => opened.clear())
  const rows = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, n) => <p key={n}>{`${prefix}${n}`}</p>)
  const show = (count: number, gather: boolean) =>
    act(() =>
      root.render(
        <Folds value={{ opened: new Set(opened), set: () => {} }}>
          <Earlier id="work:t1" gather={gather} stood={rows(count, 'stood ')}>
            {rows(count, 'small ')}
          </Earlier>
        </Folds>,
      ),
    )
  const said = () => [...page.querySelectorAll('p')].map((row) => row.textContent)

  it('folds what leaves in front of the reader, and only that', async () => {
    await show(2, false)
    // No line of its own: the working line says the steps, and opens it.
    expect(page.querySelector('button')).toBeNull()
    expect(said()).toEqual([])
    await show(3, true)
    expect(said()).toEqual(['stood 2'])
    await pass(400)
    expect(said()).toEqual([])
    opened.add('work:t1')
    await show(3, true)
    expect(said()).toEqual(['small 0', 'small 1', 'small 2'])
  })

  it('has a line of its own where no working line stands over it', async () => {
    await act(() =>
      root.render(
        <Earlier id="work:t2" head="Worked for 5m 2s · 2 steps" gather={false} stood={[]}>
          {rows(2, 'small ')}
        </Earlier>,
      ),
    )
    const head = page.querySelector('button')!
    expect(head.textContent).toBe('Worked for 5m 2s · 2 steps')
    expect(head.getAttribute('aria-expanded')).toBe('false')
    await act(() => head.click())
    expect(head.getAttribute('aria-expanded')).toBe('true')
    expect(said()).toEqual(['small 0', 'small 1'])
  })

  it('stays shut as rows from before those it has come in', async () => {
    const of = (...names: string[]) => {
      const rows = names.map((name) => <p key={name}>{name}</p>)
      return act(() =>
        root.render(
          <Earlier id="work:u1" gather={false} stood={rows}>
            {rows}
          </Earlier>,
        ),
      )
    }
    await of('c', 'd')
    expect(said()).toEqual([])
    await of('a', 'b', 'c', 'd')
    expect(said()).toEqual([])
    // One that leaves meanwhile is the only one that folds.
    await of('a', 'b', 'c', 'd', 'e')
    expect(said()).toEqual(['e'])
  })
})

describe('the working line pressed while it sticks to the top', () => {
  /** A column in a view of 500 px: the line's own place is 200 px down, and it sticks at 10. */
  function stuckAt(top: number) {
    const box = document.createElement('div')
    box.innerHTML = '<main><div><p></p><section></section></div></main>'
    page.append(box)
    const [line, under] = [box.querySelector('p')!, box.querySelector('section')!]
    box.scrollTop = top
    const rect = (top: number) => ({ top, bottom: top + 28 }) as DOMRect
    line.getBoundingClientRect = () => rect(Math.max(10, 200 - box.scrollTop))
    under.getBoundingClientRect = () => rect(228 - box.scrollTop)
    return { box, line }
  }

  it('has the view go up to where the line stands, step by step', async () => {
    const { box, line } = stuckAt(5000)
    leadToLine(box, line)
    expect(box.scrollTop).toBe(5000)
    await pass(100)
    expect(box.scrollTop).toBeLessThan(5000)
    expect(box.scrollTop).toBeGreaterThan(190)
    await pass(400)
    expect(box.scrollTop).toBe(190)
  })

  it('leaves the view where the line is in its place', async () => {
    const { box, line } = stuckAt(120)
    leadToLine(box, line)
    await pass(400)
    expect(box.scrollTop).toBe(120)
  })

  it('gives way to your own scrolling', async () => {
    const { box, line } = stuckAt(5000)
    leadToLine(box, line)
    await pass(60)
    window.dispatchEvent(new Event('wheel'))
    const now = box.scrollTop
    await pass(400)
    expect(box.scrollTop).toBe(now)
  })
})
