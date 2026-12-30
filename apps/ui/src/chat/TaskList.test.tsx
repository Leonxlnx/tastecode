// @vitest-environment happy-dom
import type { ChatTask } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TaskList, taskAt } from './TaskList'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const list = (states: string): ChatTask[] =>
  [...states].map((one, i) => ({
    text: `Task ${i}`,
    state: one === 'd' ? 'done' : one === 'r' ? 'running' : 'open',
  })) as ChatTask[]

it('is on the running task, else on the first that is still to do', () => {
  expect(taskAt(list('ddroo'))).toBe(2)
  expect(taskAt(list('dddoo'))).toBe(3)
  expect(taskAt(list('ddd'))).toBe(-1)
  expect(taskAt([])).toBe(-1)
})

it('marks that task alone', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(<TaskList tasks={list('ddoo')} />))
  expect([...host.querySelectorAll('[aria-current]')].map((el) => el.textContent)).toEqual([
    'Task 2',
  ])
  await act(async () => root.unmount())
})

it('brings that task into the middle of a long list, from the start of a row', async () => {
  const sizes = {
    offsetTop(this: HTMLElement) {
      return this.tagName === 'LI' ? 8 + [...this.parentElement!.children].indexOf(this) * 24 : 0
    },
    offsetHeight: () => 24,
    clientHeight: () => 110,
  }
  const was = Object.keys(sizes).map(
    (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
  )
  for (const [name, get] of Object.entries(sizes))
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(<TaskList tasks={list('ddddddddddoooooo')} />))
    // The eleventh stands 240 down; half of the room over it is 43: the row at 192 comes first.
    expect(host.querySelector('ol')!.scrollTop).toBe(192)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    for (const [name, before] of was)
      if (before) Object.defineProperty(HTMLElement.prototype, name, before)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
  }
})
