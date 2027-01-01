// @vitest-environment happy-dom
import type { ChatTask } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TaskList, TasksCard, taskAt } from './TaskList'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// happy-dom has no animations; where the rows glide was looked at in the built interface.
Element.prototype.getAnimations ??= () => []

const list = (states: string): ChatTask[] =>
  [...states].map((one, i) => ({
    text: `Task ${i}`,
    state: one === 'd' ? 'done' : one === 'r' ? 'running' : 'pending',
  }))

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  localStorage.clear()
})

it('is on the running task, else on the first that is still to do', () => {
  expect(taskAt(list('ddroo'))).toBe(2)
  expect(taskAt(list('dddoo'))).toBe(3)
  expect(taskAt(list('ddd'))).toBe(-1)
  expect(taskAt([])).toBe(-1)
})

describe('the whole list', () => {
  const draw = (tasks: ChatTask[], shown = true) =>
    act(async () => root.render(<TaskList tasks={tasks} shown={shown} />))

  it('marks that task alone', async () => {
    await draw(list('ddoo'))
    expect([...host.querySelectorAll('[aria-current]')].map((el) => el.textContent)).toEqual([
      'Task 2',
    ])
  })

  describe('when it is a long one', () => {
    // happy-dom lays nothing out: 24 px rows in a list as high as `height` says.
    let height = 200
    const sizes = new Set<() => void>()
    const grow = (to: number) => {
      height = to
      for (const heard of sizes) heard()
    }
    const size = (name: string, get: (this: HTMLElement) => number) => {
      const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get })
      return () => {
        if (was) Object.defineProperty(HTMLElement.prototype, name, was)
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
      }
    }
    let back: (() => void)[] = []
    beforeEach(() => {
      height = 200
      back = [
        size('offsetTop', function () {
          return this.matches('.yl-plan__task')
            ? [...this.parentElement!.children].indexOf(this) * 24 + 7
            : 0
        }),
        size('offsetHeight', function () {
          return this.matches('.yl-plan__task') ? 24 : 0
        }),
        size('clientHeight', function () {
          return this.matches('.yl-plan__list') ? height : 0
        }),
      ]
      vi.stubGlobal(
        'ResizeObserver',
        class {
          heard: () => void
          constructor(heard: () => void) {
            this.heard = heard
          }
          observe() {
            sizes.add(this.heard)
          }
          unobserve() {}
          disconnect() {
            sizes.delete(this.heard)
          }
        },
      )
    })
    afterEach(() => {
      for (const one of back) one()
      vi.unstubAllGlobals()
    })
    const box = () => host.querySelector('.yl-plan__list')!
    const tasksAt = (now: number, of = 18) =>
      list(Array.from({ length: of }, (_, i) => (i < now ? 'd' : i === now ? 'r' : 'o')).join(''))

    it('keeps the task under way in view, once per task', async () => {
      await draw(tasksAt(2))
      expect(box().scrollTop).toBe(0)
      await draw(tasksAt(12))
      // In the middle of what is seen: 12 * 24 - (200 - 24) / 2.
      expect(box().scrollTop).toBe(200)
      // Scrolled away by hand: neither the same list again nor a new height moves it.
      box().dispatchEvent(new Event('wheel'))
      box().scrollTop = 0
      await draw(tasksAt(12))
      grow(150)
      expect(box().scrollTop).toBe(0)
    })

    it('has the task under way whole and in its middle once it is unfolded', async () => {
      await draw(tasksAt(12, 40), false)
      expect(box().scrollTop).toBe(0)
      // The fold's motion starts: only the list's padding has a height yet.
      height = 10
      await draw(tasksAt(12, 40))
      // Never above the edge while there is no room for it.
      expect(box().scrollTop).toBe(12 * 24)
      for (const now of [40, 130, 220]) grow(now)
      expect(box().scrollTop).toBe(12 * 24 - (220 - 24) / 2)
    })
  })
})

describe('the card over the chat box', () => {
  const draw = (tasks: ChatTask[], busy = true) =>
    act(async () => root.render(<TasksCard tasks={tasks} busy={busy} />))
  const head = () => host.querySelector<HTMLButtonElement>('.yl-plan__head')!
  const rows = () =>
    [...host.querySelectorAll<HTMLElement>('.yl-plan__task')].map(
      (row) => `${row.textContent} ${row.dataset['state']}`,
    )
  const mark = () =>
    head().querySelector('.yl-run') ? 'turns' : head().querySelector('mask') ? 'check' : 'ring'

  it('is one line: the task the agent is on, and which one of them that is', async () => {
    await draw(list('ro'))
    expect(head().textContent).toBe('Task 01 of 2')
    expect(head().getAttribute('aria-expanded')).toBe('false')
    expect(mark()).toBe('turns')
    // Between two tasks it names none: the next one, and the work still goes on.
    await draw(list('do'))
    expect(head().textContent).toBe('Task 12 of 2')
    expect(mark()).toBe('turns')
  })

  it('opens to the others: what comes next, then what is done, nothing twice', async () => {
    await draw(list('ddroro'))
    await act(async () => head().click())
    expect(head().textContent).toBe('Task 23 of 6')
    expect(head().getAttribute('aria-expanded')).toBe('true')
    expect(rows()).toEqual([
      'Task 4 running',
      'Task 3 pending',
      'Task 5 pending',
      'Task 0 done',
      'Task 1 done',
    ])
  })

  it('is as high with a task more done, to the last one', async () => {
    for (const states of ['roo', 'dro', 'ddr', 'ddd']) {
      await draw(list(states))
      expect(rows()).toHaveLength(2)
    }
    expect(head().textContent).toBe('Task 23 of 3')
    expect(mark()).toBe('check')
  })

  it('has no count and nothing to open for one task alone', async () => {
    localStorage.setItem('yolren.chat.tasks', 'open')
    await draw(list('r'))
    expect(head().textContent).toBe('Task 0')
    expect(head().disabled).toBe(true)
    expect(head().hasAttribute('aria-expanded')).toBe(false)
    expect(host.querySelector('.yl-acc')!.hasAttribute('data-open')).toBe(false)
  })

  it('tells tasks with the same words apart', async () => {
    const same = (...states: ChatTask['state'][]) =>
      states.map((state) => ({ text: 'Run the tests', state }))
    await draw(same('done', 'running', 'pending'))
    expect(rows()).toEqual(['Run the tests pending', 'Run the tests done'])
    expect(head().textContent).toBe('Run the tests2 of 3')
  })

  it('stays as you left it', async () => {
    await draw(list('ro'))
    await act(async () => head().click())
    expect(localStorage.getItem('yolren.chat.tasks')).toBe('open')
    await act(async () => root.render(null))
    await draw(list('ro'))
    expect(head().getAttribute('aria-expanded')).toBe('true')
    await act(async () => head().click())
    expect(localStorage.getItem('yolren.chat.tasks')).toBe('folded')
  })

  it('rests with the agent, and is not there with nothing in it', async () => {
    await draw(list('dro'), false)
    expect(mark()).toBe('ring')
    await draw([])
    expect(host.innerHTML).toBe('')
  })
})
