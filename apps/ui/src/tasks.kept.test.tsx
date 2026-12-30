// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { HostMessage } from '@yolren/contracts'

const listeners = new Set<(message: HostMessage) => void>()
vi.mock('./host', () => ({
  host: {
    demo: false,
    send: () => {},
    on: (listener: (message: HostMessage) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))
const chat = { open: null as string | null, now: {} as object }
vi.mock('./chat/store', () => ({
  currentChat: () => chat.open,
  chatNow: () => chat.now,
  openChat: () => {},
  readAhead: () => {},
}))

/** The list as a window that has just started has it. */
async function start() {
  vi.resetModules()
  listeners.clear()
  const tasks = await import('./tasks')
  let now: ReturnType<typeof tasks.useTasks> = []
  function Probe() {
    now = tasks.useTasks()
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<Probe />))
  return {
    now: () => now.map(({ command, status, unseen }) => ({ command, status, unseen })),
    tasks,
    tell: (message: HostMessage) => act(() => listeners.forEach((listen) => listen(message))),
    end: () => act(() => root.unmount()),
  }
}

it('still says after a restart what ran, and what ended while the app was closed', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const row = { threadId: 'th1', chat: 'Small game', startedAt: Date.now() - 60_000 }
  const build = { ...row, id: 'b1', description: 'pnpm build' }
  const dev = { ...row, id: 'b2', description: 'pnpm dev' }
  const watch = { ...row, id: 'b3', description: 'pnpm watch' }

  const first = await start()
  first.tell({ type: 'tasks.list', tasks: [build, dev, watch] })
  const ended = { threadId: 'th1', id: 'b1', endedAt: Date.now(), how: 'failed' as const, code: 1 }
  first.tell({ type: 'tasks.list', tasks: [dev, watch], ended: [ended] })
  window.dispatchEvent(new Event('pagehide'))
  first.end()

  const second = await start()
  // Whether the others still run, only the server's list says.
  expect(second.now()).toEqual([{ command: 'pnpm build', status: 'failed' }])
  second.tell({ type: 'tasks.list', tasks: [watch] })
  expect(second.now()).toEqual(
    expect.arrayContaining([
      { command: 'pnpm build', status: 'failed' },
      { command: 'pnpm dev', status: 'ended', unseen: true },
      { command: 'pnpm watch', status: 'running' },
    ]),
  )
  act(() => second.tasks.clearFinished())
  second.end()

  // Cleared is cleared; what cannot be read is as if nothing was kept.
  const third = await start()
  third.tell({ type: 'tasks.list', tasks: [] })
  expect(third.now()).toEqual([{ command: 'pnpm watch', status: 'ended', unseen: true }])
  third.end()
  localStorage.setItem('yolren.tasks', '{"at":1,"tasks":[null,{"id":3}]}')
  const fourth = await start()
  expect(fourth.now()).toEqual([])
  fourth.end()
})

it('hears from the server how one ended while only the window was away', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  const row = { threadId: 'th1', chat: 'Small game', startedAt: Date.now() - 60_000 }
  const first = await start()
  first.tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b1', description: 'pnpm build' }] })
  window.dispatchEvent(new Event('pagehide'))
  first.end()
  const second = await start()
  second.tell({
    type: 'tasks.list',
    tasks: [],
    ended: [{ threadId: 'th1', id: 'b1', endedAt: Date.now(), how: 'done' }],
  })
  expect(second.now()).toEqual([{ command: 'pnpm build', status: 'done' }])
  act(() => second.tasks.clearFinished())
  second.end()
})

it('goes on with a command of a turn when only the window was away', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  const at = Date.now() - 60_000
  const step = { id: 's1', kind: 'tool', tool: 'run', title: 'Run', detail: 'pnpm test', at }
  const summary = { state: 'running', title: 'Small game' }
  chat.open = 'th1'
  chat.now = { summary, data: { loaded: true, items: [{ ...step, state: 'running' }] } }
  const first = await start()
  first.tell({ type: 'tasks.list', tasks: [] })
  const runs = [{ command: 'pnpm test', status: 'running' }]
  expect(first.now()).toEqual(runs)
  window.dispatchEvent(new Event('pagehide'))
  first.end()

  // The window is here again before its chat is: nobody says that the command ended.
  chat.now = { summary }
  const second = await start()
  second.tell({ type: 'tasks.list', tasks: [] })
  expect(second.now()).toEqual([])
  chat.now = { summary, data: { loaded: true, items: [{ ...step, state: 'running' }] } }
  act(() => second.tasks.look())
  expect(second.now()).toEqual(runs)
  window.dispatchEvent(new Event('pagehide'))
  second.end()

  // The chats came after the list: what was taken for ended runs after all.
  chat.now = {}
  const third = await start()
  third.tell({ type: 'tasks.list', tasks: [] })
  expect(third.now()).toEqual([{ command: 'pnpm test', status: 'ended', unseen: true }])
  chat.now = { summary, data: { loaded: true, items: [{ ...step, state: 'running' }] } }
  act(() => third.tasks.look())
  expect(third.now()).toEqual(runs)
  third.end()
})
