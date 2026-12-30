// @vitest-environment happy-dom
import type { ChatItem } from '@yolren/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { chatRowsOf } from './rows'
import { bringStep, stepAt } from './to-step'

const user = (id: string) => ({ id, kind: 'user', at: 1, parts: [{ text: 'Go' }] }) as ChatItem
const text = (id: string) => ({ id, kind: 'text', text: 'Said' }) as ChatItem
const tool = (id: string, parent?: string) =>
  ({ id, kind: 'tool', tool: 'agent', title: 'Subagent', state: 'done', parent }) as ChatItem
const end = (id: string) => ({ id, kind: 'turn', state: 'done', ms: 5000 }) as ChatItem

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('finds a step in the turn under way, and in a finished one under all that folds over it', () => {
  const { rows } = chatRowsOf(
    [
      user('u1'),
      tool('a'),
      tool('b'),
      text('t1'),
      end('e1'),
      user('u2'),
      tool('c'),
      tool('k', 'c'),
    ],
    true,
  )
  expect(stepAt(rows, 'b')).toEqual({
    turn: 0,
    run: 'a',
    at: 1,
    of: 2,
    folds: ['work:e1', 'steps:a'],
  })
  expect(stepAt(rows, 'c')).toMatchObject({ turn: 1, folds: ['steps:c'] })
  expect(stepAt(rows, 'k')).toMatchObject({ folds: ['steps:c', 'c'] })
  expect(stepAt(rows, 'u1')).toBeUndefined()
})

it('opens only what hides the step, scrolls to it and marks it for a moment', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (then: FrameRequestCallback) => frames.push(then))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  document.body.innerHTML = '<div id="box"><div class="yl-acc"><p data-step="a"></p></div></div>'
  const box = document.getElementById('box')!
  const fold = box.querySelector<HTMLElement>('.yl-acc')!
  const row = box.querySelector<HTMLElement>('[data-step]')!
  row.getBoundingClientRect = () => ({ top: 500 - box.scrollTop }) as DOMRect
  const place = { turn: 0, run: 'a', at: 0, of: 1, folds: ['steps:a'] }
  const open = vi.fn(() => fold.setAttribute('data-open', ''))
  const go = () => bringStep({ box, column: box, step: 'a', place, open, line: () => 0 })
  const run = () => {
    while (frames.length > 0) {
      clock += 50
      frames.shift()!(clock)
    }
  }
  go()
  expect(open).toHaveBeenCalledWith('steps:a')
  run()
  expect(box.scrollTop).toBe(444)
  expect(row.hasAttribute('data-step-found')).toBe(true)
  // That name is Settings' search's, whose frame would stand around the row (desktop.css).
  expect(row.hasAttribute('data-found')).toBe(false)
  // In sight already: nothing is opened for it.
  open.mockClear()
  go()
  expect(open).not.toHaveBeenCalled()
})
