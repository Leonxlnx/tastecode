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

const { Earlier, useSight } = await import('./Earlier')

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

describe('the line over the earlier work of a running turn', () => {
  const rows = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, n) => <p key={n}>{`${prefix}${n}`}</p>)
  const show = (count: number, gather: boolean) =>
    act(() =>
      root.render(
        <Earlier id="work:t1" steps={count} gather={gather} stood={rows(count, 'stood ')}>
          {rows(count, 'small ')}
        </Earlier>,
      ),
    )
  const said = () => [...page.querySelectorAll('p')].map((row) => row.textContent)

  it('folds what leaves in front of the reader, and only that', async () => {
    await show(2, false)
    expect(page.querySelector('button')?.textContent).toBe('Earlier work · 2 steps')
    expect(said()).toEqual([])
    await show(3, true)
    expect(said()).toEqual(['stood 2'])
    await pass(400)
    expect(said()).toEqual([])
    await act(() => page.querySelector('button')!.click())
    expect(said()).toEqual(['small 0', 'small 1', 'small 2'])
  })

  it('stays shut as rows from before those it has come in', async () => {
    const of = (...names: string[]) => {
      const rows = names.map((name) => <p key={name}>{name}</p>)
      return act(() =>
        root.render(
          <Earlier id="work:u1" steps={9} gather={false} stood={rows}>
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
