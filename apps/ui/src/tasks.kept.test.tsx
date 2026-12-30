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

// They look when they are told to: a window that was ended here would go on looking.
vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)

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

it('says what became of a command that a restart cut off while its chat goes on', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const now = Date.now()
  const left = { chat: 'th1', command: 'pnpm test', from: 'Small game', started: now - 600_000 }
  const step = { id: 's1', kind: 'tool', tool: 'run', title: 'Run', at: left.started }
  const cut = [
    { ...step, state: 'done', detail: 'pnpm test' },
    { id: 't1', kind: 'turn', state: 'stopped', ms: 1, files: [], cut: true },
    { id: 't2', kind: 'turn', state: 'done', ms: 1, files: [] },
    { id: 'said', kind: 'text', text: 'Going on' },
  ]
  const summary = { state: 'running', title: 'Small game' }
  const away = [{ command: 'pnpm test', status: 'ended', unseen: true }]
  for (const later of ['open', 'at rest']) {
    const tasks = [{ ...left, id: 'th1/s1', step: 's1', status: 'running' }]
    localStorage.setItem('yolren.tasks', JSON.stringify({ at: now - 40_000, tasks }))
    // Its chat is at work again before the list came, and not read yet.
    chat.open = null
    chat.now = { summary }
    const window = await start()
    window.tell({ type: 'tasks.list', tasks: [] })
    act(() => window.tasks.look())
    expect(window.now()).toEqual([])
    chat.now =
      later === 'open'
        ? { summary, data: { loaded: true, items: cut } }
        : { summary: { ...summary, state: 'idle' } }
    act(() => window.tasks.look())
    expect(window.now()).toEqual(away)
    window.end()
  }
})

it('lists what ran while nothing showed the list', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  vi.resetModules()
  listeners.clear()
  const every = vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  every.mockClear()
  const item = { id: 's1', kind: 'tool', tool: 'run', title: 'Run', detail: 'pnpm test' }
  const at = Date.now() - 16_000
  const said = (state: string, more = {}) => ({
    summary: { state: 'running', title: 'Small game' },
    data: { loaded: true, items: [{ ...item, at, state, ...more }] },
  })
  chat.open = 'th1'
  chat.now = said('running')
  const tasks = await import('./tasks')
  tasks.startTasks()
  const look = every.mock.calls[0]![0] as () => void
  look()
  chat.now = said('done', { ms: 16_000 })
  look()
  // Only now is the panel opened.
  let now: ReturnType<typeof tasks.useTasks> = []
  function Probe() {
    now = tasks.useTasks()
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<Probe />))
  expect(now).toMatchObject([{ command: 'pnpm test', status: 'done' }])
  act(() => root.unmount())
})
