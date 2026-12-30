// @vitest-environment happy-dom
import type { ChatItem } from '@yolren/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatMirror } from '../engine/chat/mirror'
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
    step: 'b',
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

it('finds a helper by its own id in a row that began as the script or the question before it', () => {
  const mirror = new ChatMirror({
    cwd: '',
    setup: { agent: 'x', model: '', effort: '', mode: 'ask' },
  })
  const base = { turnId: 't1', type: 'tool_call', status: 'started', createdAt: 1000 }
  const events = [
    { type: 'turn.started', turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 1 } },
    {
      type: 'item.started',
      item: {
        ...base,
        id: 's1',
        text: 'exec\nawait tools.spawn_agent({task_name: "look", message: "Look around"})',
      },
    },
    {
      type: 'item.started',
      item: {
        ...base,
        id: 'h1',
        text: 'spawn_agent\n{"task_name":"look"}',
        subagent: { id: 'a', name: 'Scout', state: 'running' },
      },
    },
  ]
  events.forEach((event, at) => mirror.apply(event as never, at + 1))
  const { items } = mirror.history()
  const row = items.find((item) => item.kind === 'tool' && item.helper)!
  expect(row).toMatchObject({ id: 's1', step: 'h1', helper: { item: 'h1' } })
  const { rows } = chatRowsOf([user('u1'), ...items], true)
  // The page knows the row by its own id: that is where it goes.
  expect(stepAt(rows, 'h1')).toMatchObject({ step: 's1', run: 's1', folds: ['steps:s1'] })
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
  const place = { step: 'a', turn: 0, run: 'a', at: 0, of: 1, folds: ['steps:a'] }
  const open = vi.fn(() => fold.setAttribute('data-open', ''))
  const go = () => bringStep({ box, column: box, place, open, line: () => 0 })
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
  expect(row.hasAttribute('data-led-to')).toBe(true)
  // That name is Settings' search's, whose frame would stand around the row (desktop.css).
  expect(row.hasAttribute('data-found')).toBe(false)
  // In sight already: nothing is opened for it.
  open.mockClear()
  go()
  expect(open).not.toHaveBeenCalled()
})
