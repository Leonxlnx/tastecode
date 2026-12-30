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
