// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Steps, type Tool } from './items'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// A running step's icon draws in a worker, which happy-dom has none of.
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

const run = (over: Partial<Tool>): Tool => ({
  id: 'r1',
  kind: 'tool',
  tool: 'run',
  name: 'shell',
  title: 'Run',
  detail: 'pnpm test',
  state: 'done',
  ...over,
})

let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers({ now: 100_000 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const draw = (item: Tool) =>
  act(() => root.render(<Steps chat="c" items={[item]} live={item.state === 'running'} />))
const time = () => host.querySelector('.yl-tl__time')?.textContent ?? ''
/** The line under the row, while it shows. */
const says = () => host.querySelector('.yl-acc[data-open] > .yl-acc__inner > .yl-tl__says')
const head = () => host.querySelector<HTMLButtonElement>('.yl-tl__row:not(.yl-steps__sum)')!

describe("a step's row says how it went", () => {
  it('counts while it runs, once that is worth saying, then says how long it took', () => {
    draw(run({ state: 'running', at: 100_000 }))
    expect(time()).toBe('')
    act(() => void vi.advanceTimersByTime(1500))
    expect(time()).toBe('')
    act(() => void vi.advanceTimersByTime(3500))
    expect(time()).toBe('5s')
    draw(run({ ms: 241_000 }))
    expect(time()).toBe('4m 1s')
    draw(run({ ms: 900 }))
    expect(time()).toBe('')
  })

  it('shows the newest line of a command that runs for a while, not of a quick one', () => {
    const at = 100_000
    draw(run({ state: 'running', at, output: 'one\ntwo' }))
    act(() => void vi.advanceTimersByTime(1000))
    expect(says()).toBeNull()
    act(() => void vi.advanceTimersByTime(1100))
    expect(says()?.textContent).toBe('two')
    draw(run({ state: 'running', at, output: 'one\ntwo\n  three  \n\n' }))
    expect(says()?.textContent).toBe('three')
    // Opened, all of it is there.
    act(() => head().click())
    expect(says()).toBeNull()
    act(() => head().click())
    draw(run({ ms: 9000, output: 'one\ntwo\nthree' }))
    expect(says()).toBeNull()
  })

  it('says that it failed, and no more: the agent went on, and why is in the opened step', () => {
    draw(run({ state: 'failed', exit: 1, why: 'AssertionError: no', output: 'AssertionError: no' }))
    expect(host.querySelector('.yl-tl__note')?.textContent).toBe('Failed')
    expect(host.querySelector('.yl-tl__note')?.getAttribute('title')).toBe('Exit code 1')
    expect(says()).toBeNull()
    act(() => head().click())
    expect(host.querySelector('.yl-acc[data-open] .yl-tl__out')?.textContent).toBe(
      'AssertionError: no',
    )
  })
})
