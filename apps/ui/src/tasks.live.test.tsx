// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClientMessage, HostMessage } from '@yolren/contracts'

const sent: ClientMessage[] = []
const listeners = new Set<(message: HostMessage) => void>()
vi.mock('./running', () => ({ drawRunning: () => {} }))
vi.mock('./host', () => ({
  host: {
    demo: false,
    engine: true,
    available: true,
    send: (message: ClientMessage) => sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))

const { stopTask, useTasks } = await import('./tasks')
const { TasksPane } = await import('./panel/Tasks')

const tell = (message: HostMessage) => act(() => listeners.forEach((listener) => listener(message)))
const row = {
  threadId: 'th1',
  id: 'b1',
  description: 'python -m http.server 8765',
  chat: 'Small game',
  startedAt: Date.now() - 5_000,
}

let root: ReturnType<typeof createRoot> | undefined
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
})

describe('the Background tasks tool in the app', () => {
  it('shows what an agent left running, and stops it through the server', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const box = document.createElement('div')
    document.body.append(box)
    root = createRoot(box)
    act(() => root!.render(<TasksPane active={false} />))
    // It asks the server for the list once something shows it.
    expect(sent.filter((one) => one.type.startsWith('tasks.'))).toEqual([{ type: 'tasks.watch' }])
    expect(box.textContent).toContain('Nothing running')

    tell({ type: 'tasks.list', tasks: [row] })
    expect(box.textContent).toContain('python -m http.server 8765')
    expect(box.textContent).toContain('Small game')
    expect(box.textContent).toContain('1 running')

    const stop = box.querySelector<HTMLButtonElement>('.yl-task__stop')!
    expect(stop.getAttribute('aria-label')).toBe('Stop python -m http.server 8765')
    act(() => stop.click())
    expect(sent.at(-1)).toEqual({ type: 'tasks.stop', threadId: 'th1', taskId: 'b1' })

    // The server's next list no longer has it: it ended by the Stop.
    tell({ type: 'tasks.list', tasks: [] })
    expect(box.textContent).toContain('Stopped')
    expect(box.querySelector('.yl-task__stop')).toBeNull()
  })

  it('takes one that ended on its own off as finished', () => {
    tell({ type: 'tasks.list', tasks: [{ ...row, id: 'b2', description: 'npm run dev' }] })
    tell({ type: 'tasks.list', tasks: [] })
    const seen: ReturnType<typeof useTasks>[] = []
    function Probe() {
      seen.push(useTasks())
      return null
    }
    const box = document.createElement('div')
    root = createRoot(box)
    act(() => root!.render(<Probe />))
    expect(seen.at(-1)!.find((task) => task.command === 'npm run dev')).toMatchObject({
      status: 'done',
    })
    // A stop for a task that is not running asks nothing.
    const before = sent.length
    stopTask('th1:b2')
    expect(sent).toHaveLength(before)
  })
})
