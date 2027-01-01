// @vitest-environment happy-dom
/** What an agent thought, among the steps it thought it for. */
import type { ChatItem } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Steps, type Tool } from './items'
import { setThoughtsShown } from './thoughts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// A running step's icon draws in a worker, which happy-dom has none of.
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

type Thought = Extract<ChatItem, { kind: 'thinking' }>
const thought = (id: string, over: Partial<Thought>): Thought => ({ id, kind: 'thinking', ...over })
const read = (id: string): Tool => ({
  id,
  kind: 'tool',
  tool: 'read',
  name: 'read',
  title: 'Read',
  detail: `${id}.ts`,
  state: 'done',
})

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  act(() => setThoughtsShown(true))
  host.remove()
})

const draw = (items: (Tool | Thought)[], live = false) =>
  act(() => root.render(<Steps chat="c" items={items} live={live} />))
/** A row by its title: the line the steps fold behind is drawn before them all, shut. */
const rowOf = (title: string) =>
  [...host.querySelectorAll<HTMLElement>('.yl-tl__row')].find(
    (one) => one.querySelector('.yl-tl__title')?.textContent === title,
  )!
const rows = () => [...host.querySelectorAll('.yl-tl__title')].map((one) => one.textContent)

describe('a thought', () => {
  it('stands before the step it was for, says how long it took, and opens to its words', () => {
    draw([
      read('r1'),
      thought('t1', { ms: 12_000, text: '**Two stores**\n\nOne is `old`.' }),
      read('r2'),
    ])
    expect(rows()).toEqual(['Read', 'Thought for 12s', 'Read'])
    expect(host.textContent).not.toContain('Two stores')
    const row = rowOf('Thought for 12s')
    act(() => row.click())
    expect(row.getAttribute('aria-expanded')).toBe('true')
    const said = host.querySelector('.yl-tl__thought')!
    expect(said.querySelector('strong')?.textContent).toBe('Two stores')
    expect(said.querySelector('code')?.textContent).toBe('old')
  })

  it('can be read while it still thinks, and stays open when it ends', () => {
    draw([thought('t2', { live: true, text: 'First' })], true)
    expect(rows()).toEqual(['Thinking'])
    act(() => rowOf('Thinking').click())
    draw([thought('t2', { live: true, text: 'First the store' })], true)
    expect(host.querySelector('.yl-tl__thought')!.textContent).toBe('First the store')
    draw([thought('t2', { ms: 3000, text: 'First the store.', cut: true })], false)
    expect(rows()).toEqual(['Thought for 3s'])
    expect(host.querySelector('.yl-tl__thought')!.textContent).toBe('First the store.… and more')
  })

  it('folds into the line of its stretch as soon as a step begins after it', () => {
    const inSight = () =>
      [...host.querySelectorAll('.yl-tl__row')]
        .filter((one) => !one.closest('.yl-acc:not([data-open])'))
        .map((one) => one.textContent)
    const done = [read('r1'), read('r2'), thought('t5', { ms: 6000, text: 'So.' })]
    draw(done, true)
    expect(inSight()).toEqual(['Read 2 files', 'Thought for 6s'])
    // It runs, and has a row of its own only once it takes a while.
    const runs: Tool = { ...read('r3'), state: 'running', at: Date.now() }
    draw([...done, runs], true)
    expect(inSight()).toEqual(['Read 2 files'])
    draw([...done, { ...runs, at: Date.now() - 9000 }], true)
    expect(inSight()).toEqual(['Read 2 files', expect.stringMatching(/^Readr3\.ts/)])
    // One step and the thought that led to it are one line as well.
    draw([thought('t6', { ms: 3000, text: 'Hm.' }), read('r4'), { ...runs, id: 'r5' }], true)
    expect(inSight()).toEqual(['Read 1 file'])
    draw([thought('t7', { ms: 3000, text: 'Hm.' })], false)
    expect(inSight()).toEqual(['Thought for 3s'])
  })

  it('has no row without words, and none while thinking is hidden', () => {
    draw([thought('t3', { ms: 5000 }), read('r3')])
    expect(rows()).toEqual(['Read'])
    draw([thought('t4', { ms: 5000, text: 'Hm.' })])
    expect(rows()).toEqual(['Thought for 5s'])
    act(() => setThoughtsShown(false))
    expect(host.childElementCount).toBe(0)
  })
})
