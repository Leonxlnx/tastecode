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
vi.mock('./chat/store', () => ({
  currentChat: () => null,
  chatNow: () => ({}),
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
  first.tell({ type: 'tasks.list', tasks: [dev, watch] })
  window.dispatchEvent(new Event('pagehide'))
  first.end()

  const second = await start()
  // Whether the others still run, only the server's list says.
  expect(second.now()).toEqual([{ command: 'pnpm build', status: 'done' }])
  second.tell({ type: 'tasks.list', tasks: [watch] })
  expect(second.now()).toEqual(
    expect.arrayContaining([
      { command: 'pnpm build', status: 'done' },
      { command: 'pnpm dev', status: 'stopped', unseen: true },
      { command: 'pnpm watch', status: 'running' },
    ]),
  )
  act(() => second.tasks.clearFinished())
  second.end()

  // Cleared is cleared; what cannot be read is as if nothing was kept.
  const third = await start()
  third.tell({ type: 'tasks.list', tasks: [] })
  expect(third.now()).toEqual([{ command: 'pnpm watch', status: 'stopped', unseen: true }])
  third.end()
  localStorage.setItem('yolren.tasks', '{"at":1,"tasks":[null,{"id":3}]}')
  const fourth = await start()
  expect(fourth.now()).toEqual([])
  fourth.end()
})
